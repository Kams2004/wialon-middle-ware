import asyncio
import time
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

import app as app_module
from tests.test_bridge import FakeJimi, FakeWialon, make_jimi, ts
from tests.test_webhook import IMEI, URL, point
from wialon_ips.bridge import BridgeConfig, JimiBridge
from wialon_ips.client import IPSGateway
from wialon_ips.jimi import fmt_time
from wialon_ips.store import LINKED, NOT_LINKED, PENDING, SENT, Store

OTHER = "990901807744512"


@pytest.fixture
def bridge(tmp_path):
    store = Store(str(tmp_path / "db"))
    store.allow([IMEI, OTHER], "jimi")
    b = JimiBridge(None, IPSGateway("127.0.0.1", 1, ping_interval=0), store, BridgeConfig())
    yield b
    store.close()


@pytest.fixture
def client(bridge, monkeypatch):
    monkeypatch.setattr(app_module, "bridge", bridge)
    monkeypatch.setattr(app_module, "api", None)
    monkeypatch.setattr(app_module.settings, "webhook_token", "")
    monkeypatch.setattr(app_module.settings, "api_key", "k")
    return TestClient(app_module.app, headers={"X-API-Key": "k"})


# ---------- journal ----------

def test_repeated_events_are_coalesced(bridge):
    s = bridge.store
    a = s.add_event("wialon", "error", "login refused", OTHER, coalesce=3600)
    b = s.add_event("wialon", "error", "login refused", OTHER, coalesce=3600)
    c = s.add_event("wialon", "error", "login refused", IMEI, coalesce=3600)   # other Tag
    s.add_event("wialon", "error", "login refused", OTHER)                     # no coalescing
    assert a == b != c
    rows = s.events(imei=OTHER)
    assert [r["repeats"] for r in rows] == [1, 2]
    assert s.event_counts(0) == {"error": 4}


def test_events_filters_and_paging(bridge):
    s = bridge.store
    for i in range(5):
        s.add_event("webhook", "info", f"push {i}", data={"tags": {IMEI: 1}})
    s.add_event("wialon", "warning", "unreachable", OTHER)
    assert [e["message"] for e in s.events(kinds=["wialon"])] == ["unreachable"]
    assert len(s.events(levels=["warning", "error"])) == 1
    assert len(s.events(imei=IMEI)) == 5            # pushes that carried the Tag
    assert s.events(q="push 3")[0]["message"] == "push 3"
    first = s.events(limit=2)
    older = s.events(limit=10, before=(first[-1]["last_ts"], first[-1]["id"]))
    assert len(first) + len(older) == 6
    assert not {e["id"] for e in first} & {e["id"] for e in older}


def test_prune_removes_old_events_and_reports_expired(bridge):
    s = bridge.store
    s.add_event("system", "info", "ancient")
    s.db.execute("UPDATE events SET last_ts = last_ts - 40 * 86400")
    s.add_event("system", "info", "recent")
    bridge.ingest([point(5, OTHER)])
    s.db.execute("UPDATE messages SET created_at = created_at - 31 * 86400")
    r = s.prune(keep_sent_days=7, max_pending_days=30, event_days=30)
    assert r["events_deleted"] == 1 and r["expired"] == {OTHER: 1}
    assert [e["message"] for e in s.events(kinds=["system"])] == ["recent"]


def test_downtime_is_recorded_at_start(bridge):
    bridge.store.set_json("heartbeat", {"at": time.time() - 3 * 86400, "clean_stop": True})
    bridge._note_downtime()
    ev = bridge.store.events(kinds=["system"])[0]
    assert ev["level"] == "error" and "was stopped" in ev["message"] and "down for 3d" in ev["message"]


def test_no_downtime_event_after_a_quick_restart(bridge):
    bridge.store.set_json("heartbeat", {"at": time.time() - 30, "clean_stop": True})
    bridge._note_downtime()
    assert bridge.store.events() == []


# ---------- HTTP ----------

def test_monitoring_api_needs_the_key(client):
    anon = TestClient(app_module.app)
    assert anon.get("/monitor/api/overview").status_code == 401
    assert client.get("/monitor/api/overview").status_code == 200


def test_push_is_journaled_and_shown_in_overview(client):
    assert client.post(URL, json=[point(10), point(4)]).status_code == 200
    ev = client.get("/monitor/api/events").json()["events"][0]
    assert ev["kind"] == "webhook" and ev["imei"] == IMEI
    assert ev["message"].startswith("Jimi push: 2 point(s), 2 new")
    assert ev["data"]["tags"] == {IMEI: 2} and ev["data"]["from"] == "testclient"

    o = client.get("/monitor/api/overview").json()
    assert o["totals"]["tags"] == 2 and o["totals"]["active"] == 1 and o["totals"]["silent"] == 1
    assert o["totals"]["received_24h"] == 2 and o["totals"]["pending"] == 2
    assert o["totals"]["unknown"] == 2
    dev = {d["imei"]: d for d in o["devices"]}
    assert dev[IMEI]["position"]["lat"] == pytest.approx(4.022735)
    assert dev[IMEI]["communication"]["state"] == "active"
    assert dev[IMEI]["wialon"]["link"] == "unknown" and dev[OTHER]["position"] is None
    assert dev[OTHER]["communication"]["state"] == "never"
    assert client.get(f"/monitor/api/tags/{IMEI}").json()["counts"]["pending"] == 2
    assert client.get("/monitor/api/tags/1234567").status_code == 404


def test_old_journal_and_labels_are_migrated_into_the_registry(tmp_path):
    path = str(tmp_path / "db")
    s = Store(path)
    s.allow([IMEI, OTHER], "jimi")
    s.add_event("wialon", "error", "Wialon refused the login: no Wialon IPS unit ...", OTHER)
    s.add_event("wialon", "info", "Delivered 3 point(s) to Wialon", IMEI)
    s.set_json("labels", {IMEI: "BA-CH 152635"})
    s.db.execute("DELETE FROM tags")
    s.close()
    tags = Store(path).tags()
    assert tags[IMEI]["wialon_link"] == LINKED and tags[IMEI]["label"] == "BA-CH 152635"
    assert tags[OTHER]["wialon_link"] == NOT_LINKED


def test_track_throughput_and_label(client):
    client.post(URL, json=[point(30), point(20), point(10)])
    pts = client.get(f"/monitor/api/tags/{IMEI}/track?hours=1").json()["points"]
    assert len(pts) == 3 and pts[0]["t"] < pts[-1]["t"] and pts[0]["status"] == "pending"
    tp = client.get("/monitor/api/throughput?hours=24").json()
    assert tp["bucket"] == 3600 and sum(s["received"] for s in tp["series"]) == 3

    assert client.put(f"/monitor/api/tags/{IMEI}/label", json={"label": "BA-CH 152635"}).status_code == 200
    dev = {d["imei"]: d for d in client.get("/monitor/api/overview").json()["devices"]}
    assert dev[IMEI]["label"] == "BA-CH 152635"
    assert client.get("/monitor/api/events?kind=admin").json()["events"][0]["imei"] == IMEI


def test_bad_filters_are_refused(client):
    assert client.get("/monitor/api/events?kind=nope").status_code == 422
    assert client.put("/monitor/api/tags/abc/label", json={"label": "x"}).status_code == 422


def test_allowlist_changes_are_journaled(client):
    client.delete(f"/bridge/allowed/{OTHER}")
    client.post("/bridge/allowed/123456789012345")
    msgs = [e["message"] for e in client.get("/monitor/api/events?kind=admin").json()["events"]]
    assert msgs[0].startswith("Added to the allowlist") and msgs[1].startswith("Removed from")


def test_wialon_units_without_token(client):
    assert client.get("/monitor/api/wialon/units").json()["error"]


# ---------- Wialon link tracking ----------

def test_link_is_recorded_from_deliveries_and_refusals(tmp_path):
    async def run():
        wialon = FakeWialon(known={IMEI})
        server = await asyncio.start_server(wialon.handle, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        store = Store(str(tmp_path / "db"))
        store.allow([IMEI, OTHER], "jimi")
        gw = IPSGateway("127.0.0.1", port, ping_interval=0, timeout=2)
        b = JimiBridge(None, gw, store)
        b.ingest([point(5), point(5, OTHER)])
        await b.send_pending()
        tags = store.tags()
        assert tags[IMEI]["wialon_link"] == LINKED and tags[IMEI]["wialon_linked_at"]
        assert tags[OTHER]["wialon_link"] == NOT_LINKED

        # the unit is created in Wialon: the link check finds it and sends at once
        wialon.known.add(OTHER)
        b.devices[OTHER].next_attempt = time.monotonic() + 600
        results = await b.check_wialon_links([OTHER])
        assert results == {OTHER: LINKED}
        assert b.devices[OTHER].next_attempt == 0
        await b.send_pending()
        assert store.stats()[OTHER] == {SENT: 1}
        msgs = [e["message"] for e in store.events(imei=OTHER, kinds=["wialon"])]
        assert any(m.startswith("Linked") for m in msgs)
        await gw.stop(); server.close()
    asyncio.run(run())


def test_link_check_never_tries_imeis_that_are_not_allowed(tmp_path):
    async def run():
        wialon = FakeWialon(known=set())
        server = await asyncio.start_server(wialon.handle, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        store = Store(str(tmp_path / "db"))
        store.allow([IMEI], "jimi")
        b = JimiBridge(None, IPSGateway("127.0.0.1", port, ping_interval=0), store)
        assert await b.check_wialon_links([IMEI, "123456789012345"]) == {IMEI: NOT_LINKED}
        assert [i for i, _ in wialon.log] == [IMEI]
        server.close()
    asyncio.run(run())


def test_link_check_reports_an_unreachable_server(tmp_path):
    async def run():
        store = Store(str(tmp_path / "db"))
        store.allow([IMEI], "jimi")
        b = JimiBridge(None, IPSGateway("127.0.0.1", 1, ping_interval=0), store)
        assert await b.check_wialon_links() == {IMEI: "unreachable"}
        assert store.tags()[IMEI]["wialon_link"] == "unknown"      # no definitive answer
    asyncio.run(run())


# ---------- recovering what the webhook missed ----------

def test_reconcile_fetches_only_the_gap_after_the_last_pushed_point(tmp_path):
    async def run():
        fake = FakeJimi()
        store = Store(str(tmp_path / "db"))
        b = JimiBridge(make_jimi(fake), IPSGateway("127.0.0.1", 1, ping_interval=0), store,
                       BridgeConfig(overlap_minutes=0), mode="hybrid")
        store.set_json("webhook_live", {"since": "2026-01-01T00:00:00+00:00"})
        b.webhook_live_since = "2026-01-01T00:00:00+00:00"
        assert not b.polling_active
        b.ingest([point(60)])                              # last point the webhook delivered
        # the service was down: Jimi has 3 newer points the webhook never delivered
        fake.locations = [{"imei": IMEI, "deviceName": "Tag 1", "lat": 4.02, "lng": 9.70,
                           "gpsTime": ts(5), "status": "1", "batteryPowerVal": "77"}]
        fake.tracks = {IMEI: [{"lat": 4.02, "lng": 9.70, "gpsTime": ts(m)} for m in (90, 40, 20, 5)]}
        assert await b.poll_once(reconcile=True) == 3       # 40, 20, 5 (90 is before the gap)
        assert store.stats()[IMEI] == {PENDING: 4}
        ev = store.events(kinds=["poll"])[0]
        assert ev["level"] == "warning" and ev["message"].startswith("Recovered 3 point(s)")
        t = store.tags()[IMEI]
        assert t["jimi_name"] == "Tag 1" and t["jimi_online"] == 1 and t["jimi_battery"] == 77
        # nothing new: one location call, no track call
        n = fake.calls.count("jimi.device.track.list")
        assert await b.poll_once(reconcile=True) == 0
        assert fake.calls.count("jimi.device.track.list") == n
        await b.jimi.close()
    asyncio.run(run())


# ---------- liveness ----------

def test_health_fails_when_a_background_task_dies(client, bridge):
    async def boom():
        raise RuntimeError("bug")

    async def run():
        t = asyncio.create_task(boom(), name="wialon-send")
        await asyncio.sleep(0)
        return t
    bridge._tasks = [asyncio.run(run())]
    assert "wialon-send stopped" in bridge.liveness_problem()
    r = client.get("/health")
    assert r.status_code == 503 and r.json()["detail"]["bridge"] == "broken"
    bridge._tasks = []
    assert client.get("/health").status_code == 200


def test_health_fails_when_the_sender_is_stuck(bridge):
    bridge._tasks = [object.__new__(type("T", (), {"done": lambda self: False}))]
    bridge._loop_beat = time.monotonic() - 10_000
    assert "stuck" in bridge.liveness_problem()


def test_recovery_after_an_outage_rereads_the_whole_window(tmp_path):
    async def run():
        fake = FakeJimi()
        store = Store(str(tmp_path / "db"))
        b = JimiBridge(make_jimi(fake), IPSGateway("127.0.0.1", 1, ping_interval=0), store,
                       BridgeConfig(overlap_minutes=0), mode="hybrid")
        b.webhook_live_since = "2026-01-01T00:00:00+00:00"
        newest = point(2)
        b.ingest([point(120), newest])          # before the outage, and right after the restart
        same_time = fmt_time(datetime.fromtimestamp(newest["gpsTime"] / 1000, timezone.utc))
        fake.locations = [{"imei": IMEI, "lat": 4.02, "lng": 9.70, "gpsTime": same_time}]
        fake.tracks = {IMEI: [{"lat": 4.02, "lng": 9.70, "gpsTime": ts(m)} for m in (90, 60, 30)]}
        # the newest point is already stored: a normal check fetches nothing
        assert await b.poll_once(reconcile=True) == 0
        # an outage between 100 and 10 minutes ago was detected at start-up
        store.set_json("heartbeat", {"at": time.time() - 100 * 60, "clean_stop": False})
        b._note_downtime()
        assert "will be fetched from the Jimi API" in store.events(kinds=["system"])[0]["message"]
        await b._reconcile()
        assert store.stats()[IMEI] == {PENDING: 5}       # 90, 60, 30 recovered
        assert b._recover_since is None                   # done: back to normal checks
        await b.jimi.close()
    asyncio.run(run())


def test_recovery_since_a_date_can_be_requested(client, bridge):
    bridge.jimi = object()                               # credentials present
    r = client.post("/monitor/api/reconcile?since=2026-11-16T08:30:00")
    assert r.status_code == 200 and bridge._recover_since is not None
    assert bridge._force_reconcile
    bridge.jimi = None
    assert client.post("/monitor/api/reconcile").status_code == 409

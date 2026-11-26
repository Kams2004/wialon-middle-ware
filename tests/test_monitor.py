import time

import pytest
from fastapi.testclient import TestClient

import app as app_module
from tests.test_webhook import IMEI, URL, point
from wialon_ips.bridge import BridgeConfig, JimiBridge
from wialon_ips.client import IPSGateway
from wialon_ips.store import Store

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

def test_page_is_public_but_api_needs_the_key(client):
    anon = TestClient(app_module.app)
    assert anon.get("/monitor").status_code == 200
    assert "Tag Bridge" in anon.get("/monitor").text
    assert anon.get("/monitor/static/app.js").status_code == 200
    assert anon.get("/monitor/api/overview").status_code == 401
    assert client.get("/monitor/api/overview").status_code == 200


def test_push_is_journaled_and_shown_in_overview(client):
    assert client.post(URL, json=[point(10), point(4)]).status_code == 200
    ev = client.get("/monitor/api/events").json()["events"][0]
    assert ev["kind"] == "webhook" and ev["imei"] == IMEI
    assert ev["message"].startswith("Jimi push: 2 point(s), 2 new")
    assert ev["data"]["tags"] == {IMEI: 2} and ev["data"]["from"] == "testclient"

    o = client.get("/monitor/api/overview").json()
    assert o["totals"]["tags"] == 2 and o["totals"]["communicating_24h"] == 1
    assert o["totals"]["received_24h"] == 2 and o["totals"]["pending"] == 2
    dev = {d["imei"]: d for d in o["devices"]}
    assert dev[IMEI]["position"]["lat"] == pytest.approx(4.022735)
    assert dev[IMEI]["unit"] == "waiting" and dev[OTHER]["position"] is None


def test_unit_state_survives_a_restart_through_the_journal(client, bridge):
    bridge.event("wialon", "error", "Wialon refused the login: no Wialon IPS unit with this "
                 "unique ID (or wrong password); points are kept", OTHER)
    bridge.event("wialon", "info", "Delivered 3 point(s) to Wialon", IMEI)
    dev = {d["imei"]: d for d in client.get("/monitor/api/overview").json()["devices"]}
    assert dev[OTHER]["unit"] == "not_in_wialon" and dev[IMEI]["unit"] == "ok"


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

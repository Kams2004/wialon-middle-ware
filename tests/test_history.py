import time
from datetime import datetime, timezone

import pytest

from tests.test_monitor import OTHER, bridge, client  # noqa: F401  (fixtures)
from tests.test_webhook import IMEI
from wialon_ips import history
from wialon_ips.protocol import Position


def put(store, imei, t, lat=4.05, lon=9.70, pos_type="GPS"):
    store.enqueue(imei, [Position(time=datetime.fromtimestamp(t, timezone.utc), lat=lat, lon=lon,
                                  params={"pos_type": pos_type})])


@pytest.fixture
def now():
    return int(time.time()) // 60 * 60


def test_history_returns_points_in_the_period_with_communication_stats(client, bridge, now):
    s = bridge.store
    # every 5 min for an hour, then 2 h of silence, then two WiFi points a minute apart
    for i in range(13):
        put(s, IMEI, now - 4 * 3600 + i * 300, lat=4.05 + i * 0.001)
    put(s, IMEI, now - 3600, pos_type="WIFI")
    put(s, IMEI, now - 3540, pos_type="WIFI")
    put(s, IMEI, now - 10 * 86400)                       # outside the period
    put(s, OTHER, now - 3600)                            # another Tag
    r = client.get(f"/monitor/api/tags/{IMEI}/history", params={"start": now - 5 * 3600, "end": now})
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 15 and len(body["points"]) == 15 and not body["truncated"]
    assert [p["t"] for p in body["points"]] == sorted(p["t"] for p in body["points"])
    st = body["stats"]
    assert st["interval"]["median"] == 300
    assert st["longest_gaps"][0] == {"seconds": 7200, "from": now - 3 * 3600, "to": now - 3600}
    assert {d["label"]: d["count"] for d in st["distribution"]}["< 1 min"] == 0
    assert {d["label"]: d["count"] for d in st["distribution"]}["1–5 min"] == 1     # the 60 s WiFi gap
    assert st["types"] == {"GPS": 13, "WIFI": 2}
    assert sum(st["by_hour"]) == 15
    assert st["distance_m"] > 1000                       # 12 steps of ~111 m
    assert body["available_types"] == {"GPS": 13, "WIFI": 2}


def test_history_filters_by_type_and_status(client, bridge, now):
    s = bridge.store
    put(s, IMEI, now - 600, pos_type="GPS")
    put(s, IMEI, now - 300, pos_type="LBS")
    first = s.history_rows(IMEI, 0, now)[0][0]
    s.mark_sent([first])
    url = f"/monitor/api/tags/{IMEI}/history"
    only_lbs = client.get(url, params={"start": now - 3600, "end": now, "types": "LBS"}).json()
    assert [p["pos_type"] for p in only_lbs["points"]] == ["LBS"]
    assert only_lbs["available_types"] == {"GPS": 1, "LBS": 1}   # chips still show every type
    sent = client.get(url, params={"start": now - 3600, "end": now, "status": "sent"}).json()
    assert [p["status"] for p in sent["points"]] == ["sent"] and sent["points"][0]["sent_at"]


def test_history_rejects_bad_periods(client, now):
    url = f"/monitor/api/tags/{IMEI}/history"
    assert client.get(url, params={"start": now, "end": now - 60}).status_code == 422
    assert client.get(url, params={"start": now - 100 * 86400, "end": now}).status_code == 422
    assert client.get(url).status_code == 200                    # default: the last 24 h


def test_by_day_uses_the_viewers_time_zone():
    day = 86400
    base = 20_000 * day                                          # a UTC midnight
    pts = [{"t": base + 23 * 3600, "lat": None, "lon": None, "rx": None, "sent_at": None,
            "pos_type": "GPS", "status": "sent"}]
    utc = history.stats(pts, base, base + day - 1, 0)
    plus2 = history.stats(pts, base, base + day - 1, 120)       # 23:00 UTC is 01:00 the next day at UTC+2
    assert utc["by_hour"][23] == 1 and plus2["by_hour"][1] == 1
    assert [d["count"] for d in utc["by_day"]] == [1]
    assert [d["count"] for d in plus2["by_day"]] == [0, 1]


def test_thin_keeps_first_and_last():
    pts = [{"t": i} for i in range(100)]
    out = history.thin(pts, 10)
    assert len(out) == 10 and out[0]["t"] == 0 and out[-1]["t"] == 99


def test_report_counts_what_jimi_pushed_and_wialon_accepted(client, bridge, now):
    s = bridge.store
    put(s, IMEI, now - 600)
    put(s, IMEI, now - 300)
    put(s, OTHER, now - 200)
    put(s, "990901807700001", now - 100)                  # pushed but not on the allowlist
    s.db.execute("UPDATE messages SET created_at = ?", (now - 60,))
    first = s.history_rows(IMEI, 0, now)[0][0]
    s.mark_sent([first])
    s.allow(["990901807799999"], "manual")                # expected, never pushed
    r = client.get("/monitor/api/report", params={"start": now - 3600, "end": now + 60}).json()
    by = {t["imei"]: t for t in r["tags"]}
    assert by[IMEI]["received"] == 2 and by[IMEI]["delivered"] == 1 and by[IMEI]["pending_now"] == 1
    assert by[OTHER]["received"] == 1 and by[OTHER]["delivered"] == 0
    assert by["990901807700001"]["received"] == 1 and not by["990901807700001"]["allowed"]
    assert by["990901807799999"]["received"] == 0 and by["990901807799999"]["allowed"]
    old = client.get("/monitor/api/report", params={"start": now - 7200, "end": now - 3600}).json()
    assert all(t["received"] == 0 for t in old["tags"])
    assert client.get("/monitor/api/report", params={"start": now, "end": now - 1}).status_code == 422

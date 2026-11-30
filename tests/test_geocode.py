import asyncio
import sqlite3

import httpx
import pytest

import app as app_module
from tests.test_monitor import bridge, client  # noqa: F401  (fixtures)
from tests.test_webhook import point
from wialon_ips.geocode import Geocoder, key, short_address

NOMINATIM = {
    "name": "", "addresstype": "road", "display_name": "Rue Joss, Bonanjo, Douala I, Douala, Wouri, Littoral, Cameroun",
    "address": {"road": "Rue Joss", "suburb": "Bonanjo", "city": "Douala", "state": "Littoral", "country": "Cameroun"},
}


def fake(answers: list):
    """A transport answering with the given (status, json) pairs in turn, recording requests."""
    seen = []

    def handler(request: httpx.Request):
        seen.append(request)
        status, body = answers[min(len(seen), len(answers)) - 1]
        return httpx.Response(status, json=body)
    return httpx.MockTransport(handler), seen


def make(answers):
    transport, seen = fake(answers)
    db = sqlite3.connect(":memory:", isolation_level=None)
    return Geocoder(db, transport=transport, interval=0), seen


def test_short_address():
    assert short_address(NOMINATIM) == "Rue Joss, Bonanjo, Douala"
    poi = {"name": "Hôpital Laquintinie", "addresstype": "amenity",
           "address": {"road": "Boulevard de la Liberté", "quarter": "Akwa", "city": "Douala"}}
    assert short_address(poi) == "Hôpital Laquintinie · Boulevard de la Liberté, Akwa, Douala"
    assert short_address({"address": {"house_number": "12", "road": "Rue X", "town": "Kribi"}}) == "12 Rue X, Kribi"
    assert short_address({"display_name": "Somewhere, Far", "address": {}}) == "Somewhere"


def test_lookup_answers_from_cache_and_queues_the_rest():
    async def run():
        g, seen = make([(200, NOMINATIM)])
        first = g.lookup([(4.04751, 9.69412), (4.04752, 9.69413)])   # same ~11 m cell
        assert first == [None, None] and g.pending == 1               # queued once
        await g.resolve(*g._queue.get_nowait())
        again = g.lookup([(4.04751, 9.69412), (4.04753, 9.69411)])
        assert [a["short"] for a in again] == ["Rue Joss, Bonanjo, Douala"] * 2
        assert len(seen) == 1 and g.pending == 0
        q = dict(seen[0].url.params)
        assert q["lat"] == "4.047510" and q["accept-language"] == "fr,en" and "TagBridge" in seen[0].headers["user-agent"]
        await g.stop()
    asyncio.run(run())


def test_no_address_and_failures():
    async def run():
        g, seen = make([(200, {"error": "Unable to geocode"}), (500, {}), (429, {})])
        assert await g.resolve(1.0, 1.0) == 0                          # interval 0 in tests
        assert g.lookup([(1.0, 1.0)]) == [{"short": None, "full": None}]   # known: nothing there
        await g.resolve(2.0, 2.0)                                       # 500: remembered as failed
        assert g.lookup([(2.0, 2.0)], queue=False) == [{"short": None, "full": None}]
        g.db.execute("UPDATE places SET fetched_at = fetched_at - 7 * 3600 WHERE key=?", (key(2.0, 2.0),))
        assert g.lookup([(2.0, 2.0)], queue=False) == [None]           # retried after a while
        assert await g.resolve(3.0, 3.0) == 600                         # 429: back off, queued again
        assert g.pending == 1 and "refused" in g.last_error
        await g.stop()

    async def unreachable():
        def boom(request):
            raise httpx.ConnectTimeout("")
        g = Geocoder(sqlite3.connect(":memory:", isolation_level=None), transport=httpx.MockTransport(boom), interval=0)
        assert await g.resolve(5.0, 5.0) == 30
        assert g.pending == 1 and "ConnectTimeout" in g.last_error      # kept, tried again later
        await g.stop()
    asyncio.run(unreachable())
    asyncio.run(run())


@pytest.fixture
def geo(bridge, monkeypatch):
    transport, _ = fake([(200, NOMINATIM)])
    g = Geocoder(bridge.store.db, transport=transport, interval=0)
    monkeypatch.setattr(app_module, "geocoder", g)
    return g


def test_places_endpoint_and_overview_addresses(client, bridge, geo):
    r = client.post("/monitor/api/places", json={"points": [[4.022735, 9.702963], [4.0, 9.0]]})
    assert r.json()["addresses"] == [None, None] and r.json()["pending"] == 2
    while geo.pending:
        asyncio.run(geo.resolve(*geo._queue.get_nowait()))
    r = client.post("/monitor/api/places", json={"points": [[4.022735, 9.702963]]})
    assert r.json()["addresses"][0]["short"] == "Rue Joss, Bonanjo, Douala"
    assert client.post("/monitor/api/places", json={"points": [[95, 0]]}).status_code == 422

    bridge.ingest([point(5, lat=4.022735, lng=9.702963)])
    dev = next(d for d in client.get("/monitor/api/overview").json()["devices"] if d["position"])
    assert dev["position"]["address"]["short"] == "Rue Joss, Bonanjo, Douala"   # same cell, cached
    imei = dev["imei"]
    pts = client.get(f"/monitor/api/tags/{imei}/history").json()["points"]
    assert pts[-1]["address"]["short"] == "Rue Joss, Bonanjo, Douala"


def test_without_geocoder_places_answers_disabled(client, monkeypatch):
    monkeypatch.setattr(app_module, "geocoder", None)
    r = client.post("/monitor/api/places", json={"points": [[4.0, 9.0]]}).json()
    assert r == {"enabled": False, "addresses": [None], "pending": 0}

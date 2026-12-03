from tests.test_monitor import OTHER, bridge, client  # noqa: F401  (fixtures)
from tests.test_webhook import URL, point

NEW = "990901807745433"       # same batch as our Tags
STRANGER = "861234567890123"  # some other device


def push(client, *imeis):
    return client.post(URL, json={"data_list": [point(5, imei=i) for i in imeis]})


def test_new_tags_wait_for_approval_by_default(client, bridge):
    push(client, NEW, STRANGER)
    body = client.get("/monitor/api/allowlist").json()
    assert body["rule"]["mode"] == "off"
    assert {w["imei"] for w in body["waiting"]} == {NEW, STRANGER}
    assert not bridge.store.is_allowed(NEW)


def test_bulk_approve_and_not_ours(client, bridge):
    push(client, NEW, STRANGER)
    assert client.post("/monitor/api/allowlist/approve", json={"imeis": [NEW]}).json()["approved"] == [NEW]
    assert bridge.store.is_allowed(NEW) and bridge.store.imeis_with_pending(allowed_only=True) != []
    client.post("/monitor/api/allowlist/ignore", json={"imeis": [STRANGER]})
    assert client.get("/monitor/api/allowlist").json()["waiting"] == []
    # a "not ours" Tag is never approved automatically, even by the widest rule
    client.put("/monitor/api/allowlist/rule", json={"mode": "all", "prefixes": []})
    push(client, STRANGER)
    assert not bridge.store.is_allowed(STRANGER)
    client.delete(f"/monitor/api/allowlist/ignore/{STRANGER}")
    assert [w["imei"] for w in client.get("/monitor/api/allowlist").json()["waiting"]] == [STRANGER]


def test_prefix_rule_approves_waiting_and_future_tags(client, bridge):
    push(client, NEW, STRANGER)
    body = client.get("/monitor/api/allowlist").json()
    assert {"prefix": "990901807", "tags": 2} in body["suggested_prefixes"]      # IMEI + OTHER of the fixture
    r = client.put("/monitor/api/allowlist/rule", json={"mode": "prefixes", "prefixes": ["990901807"]}).json()
    assert r["approved"] == [NEW]                                                 # applied to the waiting ones
    later = "990901807799999"
    push(client, later, STRANGER)
    assert bridge.store.is_allowed(later) and not bridge.store.is_allowed(STRANGER)
    allowed = {a["imei"]: a["source"] for a in bridge.store.allowed()}
    assert allowed[later] == "auto: IMEI starts with 990901807"
    msgs = [e["message"] for e in bridge.store.events(kinds=["admin"])]
    assert any(m.startswith("Automatic approval set to IMEIs starting with 990901807") for m in msgs)


def test_everything_rule_and_validation(client, bridge):
    assert client.put("/monitor/api/allowlist/rule", json={"mode": "prefixes", "prefixes": []}).status_code == 422
    assert client.put("/monitor/api/allowlist/rule", json={"mode": "prefixes", "prefixes": ["99"]}).status_code == 422
    assert client.put("/monitor/api/allowlist/rule", json={"mode": "sometimes"}).status_code == 422
    client.put("/monitor/api/allowlist/rule", json={"mode": "all", "prefixes": []})
    push(client, STRANGER)
    assert bridge.store.is_allowed(STRANGER)

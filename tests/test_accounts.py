import pytest

import app as app_module
from tests.test_monitor import bridge, client  # noqa: F401  (fixtures)
from tests.test_webhook import IMEI
from wialon_ips.users import Users, hash_password, verify_password


@pytest.fixture
def users(tmp_path, monkeypatch):
    u = Users(str(tmp_path / "users.db"))
    u.create("boss", "The Boss", "admin", "boss-pass-1")
    monkeypatch.setattr(app_module, "users", u)
    yield u
    u.close()


def as_user(client, users, name):
    v = users.get(name)["session_version"]
    return {"X-API-Key": "k", "X-Monitor-User": name, "X-Monitor-Session": str(v)}


def test_password_hashing():
    h = hash_password("secret-123")
    assert h.startswith("pbkdf2_sha256$") and "secret-123" not in h
    assert verify_password("secret-123", h) and not verify_password("secret-124", h)
    assert hash_password("secret-123") != h          # salted


def test_first_admin_is_created_only_once(tmp_path, monkeypatch):
    u = Users(str(tmp_path / "db"))
    monkeypatch.setattr(app_module, "users", u)
    monkeypatch.setattr(app_module.settings, "monitor_admin_password", "")
    app_module._first_admin()
    app_module._first_admin()
    [admin] = u.list()
    assert admin["username"] == "admin" and admin["role"] == "admin" and admin["must_change"]
    assert u.authenticate("admin", app_module.DEFAULT_ADMIN_PASSWORD)
    u.close()


def test_login_and_failed_login_are_journaled(client, users, bridge):
    r = client.post("/monitor/api/auth/login", json={"username": "Boss ", "password": "boss-pass-1"})
    assert r.status_code == 200 and r.json()["role"] == "admin" and "pw_hash" not in r.json()
    assert client.post("/monitor/api/auth/login",
                       json={"username": "boss", "password": "nope-nope"}).status_code == 401
    assert client.post("/monitor/api/auth/login",
                       json={"username": "ghost", "password": "nope-nope"}).status_code == 401
    msgs = [e["message"] for e in bridge.store.events(kinds=["access"])]
    assert "boss signed in (admin)" in msgs
    assert any(m.startswith("Failed sign-in as 'ghost'") for m in msgs)
    assert users.get("boss")["last_login_at"]


def test_admin_manages_accounts_and_changes_are_attributed(client, users, bridge):
    h = as_user(client, users, "boss")
    r = client.post("/monitor/api/users", headers=h,
                    json={"username": "ops", "name": "Ops", "role": "operator", "password": "ops-pass-1"})
    assert r.status_code == 201
    assert client.post("/monitor/api/users", headers=h,
                       json={"username": "ops", "role": "viewer", "password": "xxxxxxxx"}).status_code == 422
    assert client.post("/monitor/api/users", headers=h,
                       json={"username": "x", "password": "short"}).status_code == 422
    assert {u["username"] for u in client.get("/monitor/api/users", headers=h).json()["users"]} == {"boss", "ops"}
    r = client.patch("/monitor/api/users/ops", headers=h, json={"role": "viewer"})
    assert r.json()["role"] == "viewer"
    msgs = [e["message"] for e in bridge.store.events(kinds=["access"])]
    assert "Account ops: role operator → viewer · by boss" in msgs
    assert client.delete("/monitor/api/users/ops", headers=h).status_code == 200
    assert users.get("ops") is None


def test_roles_are_enforced(client, users):
    users.create("viewer1", "", "viewer", "viewer-pass")
    users.create("ops", "", "operator", "ops-pass-1")
    v, o = as_user(client, users, "viewer1"), as_user(client, users, "ops")
    assert client.get("/monitor/api/overview", headers=v).status_code == 200
    assert client.put(f"/monitor/api/tags/{IMEI}/label", headers=v, json={"label": "x"}).status_code == 403
    assert client.post(f"/bridge/allowed/{IMEI}", headers=v).status_code == 403
    assert client.get("/monitor/api/users", headers=v).status_code == 403
    assert client.put(f"/monitor/api/tags/{IMEI}/label", headers=o, json={"label": "x"}).status_code == 200
    assert client.get("/monitor/api/users", headers=o).status_code == 403
    assert client.get("/monitor/api/me", headers=o).json()["username"] == "ops"


def test_a_password_reset_or_disable_ends_the_session(client, users):
    users.create("ops", "", "operator", "ops-pass-1")
    old = as_user(client, users, "ops")
    assert client.get("/monitor/api/me", headers=old).status_code == 200
    client.patch("/monitor/api/users/ops", headers=as_user(client, users, "boss"), json={"password": "new-pass-12"})
    assert client.get("/monitor/api/me", headers=old).status_code == 401
    assert users.get("ops")["must_change"]               # set by someone else
    fresh = as_user(client, users, "ops")
    client.patch("/monitor/api/users/ops", headers=as_user(client, users, "boss"), json={"active": False})
    assert client.get("/monitor/api/me", headers=fresh).status_code == 401
    assert users.authenticate("ops", "new-pass-12") is None
    bogus = {"X-API-Key": "k", "X-Monitor-User": "ghost", "X-Monitor-Session": "1"}
    assert client.get("/monitor/api/overview", headers=bogus).status_code == 401


def test_the_last_admin_cannot_be_removed(client, users):
    h = as_user(client, users, "boss")
    assert client.patch("/monitor/api/users/boss", headers=h, json={"role": "viewer"}).status_code == 422
    assert client.delete("/monitor/api/users/boss", headers=h).status_code == 422
    users.create("second", "", "admin", "second-pass")
    assert client.patch("/monitor/api/users/boss", headers=h, json={"active": False}).status_code == 422  # self
    h2 = as_user(client, users, "second")
    assert client.patch("/monitor/api/users/boss", headers=h2, json={"role": "viewer"}).status_code == 200
    assert client.patch("/monitor/api/users/second", headers=h2, json={"role": "operator"}).status_code == 422


def test_change_own_password(client, users):
    h = as_user(client, users, "boss")
    r = client.put("/monitor/api/me/password", headers=h, json={"current": "wrong-one", "new": "boss-pass-2"})
    assert r.status_code == 422
    r = client.put("/monitor/api/me/password", headers=h, json={"current": "boss-pass-1", "new": "boss-pass-2"})
    assert r.status_code == 200 and not r.json()["must_change"]
    assert client.get("/monitor/api/me", headers=h).status_code == 401   # old session ended
    assert users.authenticate("boss", "boss-pass-2")


def test_an_account_is_locked_after_repeated_failures(client, users):
    bad = {"username": "boss", "password": "wrong-pass"}
    codes = [client.post("/monitor/api/auth/login", json=bad).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]
    ok = {"username": "boss", "password": "boss-pass-1"}
    assert client.post("/monitor/api/auth/login", json=ok).status_code == 429    # locked even with the right one
    other = client.post("/monitor/api/auth/login", json={"username": "someone", "password": "x" * 8})
    assert other.status_code == 401                                              # other accounts unaffected

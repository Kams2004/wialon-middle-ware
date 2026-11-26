"""Dashboard accounts: who may sign in to the monitoring dashboard and what they may do.

Roles, each including the ones below it:
  viewer    sees everything, changes nothing
  operator  also runs checks and recovery, renames Tags, edits the allowlist
  admin     also manages accounts

Passwords are stored as salted PBKDF2-SHA256 hashes. Each account has a session
version: the dashboard's session cookie carries it, and resetting a password or
disabling the account bumps it, which ends every session of that account.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import sqlite3
import time
from contextvars import ContextVar

ROLES = ("viewer", "operator", "admin")
RANK = {r: i for i, r in enumerate(ROLES)}
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,31}$")
MIN_PASSWORD = 8
ITERATIONS = 240_000

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    username        TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    role            TEXT NOT NULL,
    pw_hash         TEXT NOT NULL,
    active          INTEGER NOT NULL DEFAULT 1,
    must_change     INTEGER NOT NULL DEFAULT 0,
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at      INTEGER NOT NULL,
    created_by      TEXT,
    updated_at      INTEGER NOT NULL,
    last_login_at   INTEGER
);
"""

# The dashboard user behind the current request (None: a direct API-key caller).
actor: ContextVar[dict | None] = ContextVar("actor", default=None)


class UserError(ValueError):
    """A request the accounts rules refuse (shown to the person as is)."""


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), ITERATIONS).hex()
    return f"pbkdf2_sha256${ITERATIONS}${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iterations, salt, digest = stored.split("$")
    except ValueError:
        return False
    if algo != "pbkdf2_sha256":
        return False
    given = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), int(iterations)).hex()
    return hmac.compare_digest(given, digest)


# spend the same time on an unknown username as on a wrong password
_DUMMY_HASH = hash_password(secrets.token_hex(8))


def check_username(username: str) -> str:
    u = (username or "").strip().lower()
    if not USERNAME_RE.match(u):
        raise UserError("Username: 2-32 characters, lowercase letters, digits, '.', '_' or '-'")
    return u


def check_password(password: str) -> str:
    if len(password or "") < MIN_PASSWORD:
        raise UserError(f"Password: at least {MIN_PASSWORD} characters")
    if len(password) > 200:
        raise UserError("Password: at most 200 characters")
    return password


def check_role(role: str) -> str:
    if role not in ROLES:
        raise UserError(f"Role must be one of {', '.join(ROLES)}")
    return role


def public(row: dict | None) -> dict | None:
    """An account without its password hash."""
    if row is None:
        return None
    return {k: (bool(v) if k in ("active", "must_change") else v)
            for k, v in row.items() if k != "pw_hash"}


class Users:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA busy_timeout=5000")
        self.db.executescript(SCHEMA)
        self.failed_logins: dict[str, list[float]] = {}   # username -> recent failed sign-in times

    def close(self) -> None:
        self.db.close()

    def _row(self, username: str) -> dict | None:
        r = self.db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        return dict(r) if r else None

    def get(self, username: str) -> dict | None:
        return public(self._row(username))

    def list(self) -> list[dict]:
        rows = self.db.execute("SELECT * FROM users ORDER BY username").fetchall()
        return [public(dict(r)) for r in rows]

    def count(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM users").fetchone()[0]

    def ensure_first_admin(self, username: str, password: str, must_change: bool) -> dict | None:
        """Create the first admin when there are no accounts yet; None if accounts exist."""
        if self.count():
            return None
        return self.create(username, "Administrator", "admin", password,
                           created_by="setup", must_change=must_change)

    def create(self, username: str, name: str, role: str, password: str,
               created_by: str | None = None, must_change: bool = False) -> dict:
        username = check_username(username)
        check_role(role)
        check_password(password)
        now = int(time.time())
        try:
            self.db.execute(
                "INSERT INTO users(username, name, role, pw_hash, must_change, created_at, created_by, "
                "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (username, (name or "").strip()[:80], role, hash_password(password),
                 int(must_change), now, created_by, now))
        except sqlite3.IntegrityError:
            raise UserError(f"The username {username!r} is already taken")
        return self.get(username)

    def authenticate(self, username: str, password: str) -> dict | None:
        """The account when the username and password match an active account."""
        row = self._row((username or "").strip().lower())
        if row is None:
            verify_password(password or "", _DUMMY_HASH)
            return None
        if not verify_password(password or "", row["pw_hash"]) or not row["active"]:
            return None
        self.db.execute("UPDATE users SET last_login_at=? WHERE username=?", (int(time.time()), row["username"]))
        return self.get(row["username"])

    def session_user(self, username: str, version: int) -> dict | None:
        """The account behind a dashboard session, if that session is still valid."""
        row = self._row(username)
        if row is None or not row["active"] or row["session_version"] != version:
            return None
        return public(row)

    def _active_admins(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1").fetchone()[0]

    def update(self, username: str, by: str | None, name: str | None = None, role: str | None = None,
               active: bool | None = None, password: str | None = None) -> tuple[dict, list[str]]:
        """Change an account; returns it and a list of what changed (for the journal)."""
        row = self._row(username)
        if row is None:
            raise LookupError(username)
        changes: list[str] = []
        sets: dict = {}
        if name is not None and name.strip()[:80] != row["name"]:
            sets["name"] = name.strip()[:80]
            changes.append(f"name to {sets['name']!r}")
        if role is not None and role != row["role"]:
            sets["role"] = check_role(role)
            changes.append(f"role {row['role']} → {role}")
        if active is not None and bool(active) != bool(row["active"]):
            if by == username and not active:
                raise UserError("You cannot disable your own account")
            sets["active"] = int(active)
            changes.append("enabled" if active else "disabled")
        if password is not None:
            check_password(password)
            sets["pw_hash"] = hash_password(password)
            sets["must_change"] = int(by != username)   # someone else set it: change it at next use
            changes.append("password reset" if by != username else "password changed")
        if not sets:
            return public(row), []
        demoted = ("role" in sets and sets["role"] != "admin") or sets.get("active") == 0
        if row["role"] == "admin" and row["active"] and demoted and self._active_admins() <= 1:
            raise UserError("At least one active admin must remain")
        if "pw_hash" in sets or sets.get("active") == 0:
            sets["session_version"] = row["session_version"] + 1   # signs out its sessions
        sets["updated_at"] = int(time.time())
        cols = ", ".join(f"{k}=?" for k in sets)
        self.db.execute(f"UPDATE users SET {cols} WHERE username=?", (*sets.values(), username))
        return self.get(username), changes

    def delete(self, username: str, by: str | None) -> None:
        row = self._row(username)
        if row is None:
            raise LookupError(username)
        if by == username:
            raise UserError("You cannot delete your own account")
        if row["role"] == "admin" and row["active"] and self._active_admins() <= 1:
            raise UserError("At least one active admin must remain")
        self.db.execute("DELETE FROM users WHERE username=?", (username,))

    def change_own_password(self, username: str, current: str, new: str) -> dict:
        row = self._row(username)
        if row is None or not verify_password(current or "", row["pw_hash"]):
            raise UserError("The current password is wrong")
        if current == new:
            raise UserError("The new password must differ from the current one")
        user, _ = self.update(username, by=username, password=new)
        return user

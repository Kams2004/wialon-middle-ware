"""Durable outbox (SQLite).

Every position is written here before it is sent to Wialon, so nothing is lost
on restart or while Wialon / a unit is unavailable. (imei, gps_time) is unique,
which makes re-reading overlapping Jimi history harmless.
"""
from __future__ import annotations

import json
import sqlite3
import time
from dataclasses import asdict
from datetime import datetime, timezone

from .protocol import Position

PENDING, SENT, REJECTED, EXPIRED = "pending", "sent", "rejected", "expired"

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY,
    imei        TEXT    NOT NULL,
    gps_time    INTEGER NOT NULL,
    payload     TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'pending',
    attempts    INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT,
    created_at  INTEGER NOT NULL,
    sent_at     INTEGER,
    UNIQUE (imei, gps_time)
);
CREATE INDEX IF NOT EXISTS messages_pending ON messages (status, imei, gps_time);
CREATE TABLE IF NOT EXISTS cursors (
    imei       TEXT PRIMARY KEY,
    last_time  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS allowed_imeis (
    imei      TEXT PRIMARY KEY,
    source    TEXT NOT NULL,
    added_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ignored_imeis (
    imei     TEXT PRIMARY KEY,         -- pushed by Jimi but marked "not ours": never proposed or auto-approved
    added_at INTEGER NOT NULL,
    by       TEXT
);
CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
-- activity journal for the monitoring page; a repeated event (same kind, IMEI and
-- message within a short window) bumps `repeats` and `last_ts` instead of adding a row
CREATE TABLE IF NOT EXISTS events (
    id       INTEGER PRIMARY KEY,
    ts       REAL    NOT NULL,
    last_ts  REAL    NOT NULL,
    repeats  INTEGER NOT NULL DEFAULT 1,
    kind     TEXT    NOT NULL,
    level    TEXT    NOT NULL,
    imei     TEXT,
    message  TEXT    NOT NULL,
    data     TEXT
);
CREATE INDEX IF NOT EXISTS events_last_ts ON events (last_ts);
CREATE INDEX IF NOT EXISTS events_imei ON events (imei, last_ts);
-- registry of every IMEI seen: what Jimi says about it and whether Wialon accepts it
CREATE TABLE IF NOT EXISTS tags (
    imei               TEXT PRIMARY KEY,
    first_seen_at      INTEGER NOT NULL,
    label              TEXT,
    jimi_name          TEXT,
    jimi_seen_at       INTEGER,          -- last time the Jimi API listed it
    jimi_online        INTEGER,
    jimi_battery       REAL,
    jimi_expired       INTEGER,
    wialon_link        TEXT NOT NULL DEFAULT 'unknown',   -- linked | not_linked | unknown
    wialon_checked_at  INTEGER,          -- last definitive answer from Wialon
    wialon_detail      TEXT,
    wialon_linked_at   INTEGER           -- last time Wialon accepted its login
);
"""

LINKED, NOT_LINKED, UNKNOWN = "linked", "not_linked", "unknown"

EVENT_KINDS = ("webhook", "poll", "wialon", "system", "admin", "access")
EVENT_LEVELS = ("info", "warning", "error")


def _encode(pos: Position) -> str:
    d = asdict(pos)
    d["time"] = int(pos.time.timestamp())
    return json.dumps(d)


def _decode(payload: str) -> Position:
    d = json.loads(payload)
    d["time"] = datetime.fromtimestamp(d["time"], timezone.utc)
    return Position(**d)


class Store:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.executescript(SCHEMA)
        # every IMEI ever seen through the Jimi API (cursors) is one of our Tags
        self.db.execute("INSERT OR IGNORE INTO allowed_imeis(imei, source, added_at) "
                        "SELECT imei, 'jimi', ? FROM cursors", (int(time.time()),))
        self._migrate()

    def _migrate(self) -> None:
        now = int(time.time())
        # every IMEI we already know gets a registry row
        self.db.execute("INSERT OR IGNORE INTO tags(imei, first_seen_at) "
                        "SELECT imei, ? FROM allowed_imeis UNION SELECT imei, ? FROM messages",
                        (now, now))
        # link state used to be inferred from the journal
        for imei, msg in self.last_wialon_outcome().items():
            link = (LINKED if msg.startswith(("Delivered", "Wialon accepts")) else
                    NOT_LINKED if "refused the login" in msg else None)
            if link:
                self.db.execute("UPDATE tags SET wialon_link=? WHERE imei=? AND wialon_link='unknown'",
                                (link, imei))
        # names used to live in kv
        labels = self.get_json("labels")
        if labels:
            for imei, label in labels.items():
                self.set_label(imei, label)
            self.db.execute("DELETE FROM kv WHERE key='labels'")

    def close(self) -> None:
        self.db.close()

    # ---------- key/value ----------

    def get_json(self, key: str) -> dict | None:
        row = self.db.execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else None

    def set_json(self, key: str, value: dict) -> None:
        self.db.execute("INSERT INTO kv(key, value) VALUES(?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (key, json.dumps(value)))

    # ---------- cursors ----------

    def cursor(self, imei: str) -> datetime | None:
        row = self.db.execute("SELECT last_time FROM cursors WHERE imei=?", (imei,)).fetchone()
        return datetime.fromtimestamp(row[0], timezone.utc) if row else None

    def set_cursor(self, imei: str, t: datetime) -> None:
        self.db.execute("INSERT INTO cursors(imei, last_time) VALUES(?, ?) "
                        "ON CONFLICT(imei) DO UPDATE SET last_time=max(last_time, excluded.last_time)",
                        (imei, int(t.timestamp())))

    # ---------- allowlist ----------
    # Wialon IPS logs in by unique ID across the whole Wialon hosting, so an IMEI that
    # is not ours could land in another customer's unit. Only allowed IMEIs are sent.

    def allow(self, imeis, source: str) -> int:
        imeis = list(imeis)
        before = self.db.total_changes
        now = int(time.time())
        with self.db:
            self.db.executemany("INSERT OR IGNORE INTO allowed_imeis(imei, source, added_at) "
                                "VALUES(?, ?, ?)", [(i, source, now) for i in imeis])
        added = self.db.total_changes - before
        self.touch_tags(imeis)
        return added

    def disallow(self, imei: str) -> bool:
        return self.db.execute("DELETE FROM allowed_imeis WHERE imei=?", (imei,)).rowcount > 0

    def is_allowed(self, imei: str) -> bool:
        return self.db.execute("SELECT 1 FROM allowed_imeis WHERE imei=?", (imei,)).fetchone() is not None

    def allowed(self) -> list[dict]:
        return [{"imei": i, "source": s, "added_at": datetime.fromtimestamp(t, timezone.utc).isoformat()}
                for i, s, t in self.db.execute(
                    "SELECT imei, source, added_at FROM allowed_imeis ORDER BY imei")]

    def ignore(self, imeis, by: str | None) -> int:
        before = self.db.total_changes
        now = int(time.time())
        with self.db:
            self.db.executemany("INSERT OR IGNORE INTO ignored_imeis(imei, added_at, by) VALUES (?, ?, ?)",
                                [(i, now, by) for i in imeis])
        return self.db.total_changes - before

    def unignore(self, imei: str) -> bool:
        return self.db.execute("DELETE FROM ignored_imeis WHERE imei=?", (imei,)).rowcount > 0

    def ignored(self) -> list[dict]:
        return [{"imei": i, "added_at": t, "by": b}
                for i, t, b in self.db.execute("SELECT imei, added_at, by FROM ignored_imeis ORDER BY imei")]

    def is_ignored(self, imei: str) -> bool:
        return self.db.execute("SELECT 1 FROM ignored_imeis WHERE imei=?", (imei,)).fetchone() is not None

    def waiting_approval(self) -> list[dict]:
        """IMEIs Jimi pushed that are neither allowed nor marked "not ours", with what is stored for them."""
        rows = self.db.execute(
            "SELECT imei, min(created_at), max(created_at), count(*), sum(status='pending') FROM messages "
            "WHERE imei NOT IN (SELECT imei FROM allowed_imeis) AND imei NOT IN (SELECT imei FROM ignored_imeis) "
            "GROUP BY imei ORDER BY max(created_at) DESC").fetchall()
        return [{"imei": i, "first_received_at": a, "last_received_at": b, "points": n, "pending": p or 0}
                for i, a, b, n, p in rows]

    # ---------- messages ----------

    def enqueue(self, imei: str, positions: list[Position]) -> int:
        """Insert positions, ignoring ones already stored. Returns how many were new."""
        now = int(time.time())
        with self.db:
            before = self.db.total_changes
            self.db.executemany(
                "INSERT OR IGNORE INTO messages(imei, gps_time, payload, created_at) VALUES(?,?,?,?)",
                [(imei, int(p.time.timestamp()), _encode(p), now) for p in positions])
            return self.db.total_changes - before

    def imeis_with_pending(self, allowed_only: bool = False) -> list[str]:
        sql = "SELECT DISTINCT imei FROM messages WHERE status=?"
        if allowed_only:
            sql += " AND imei IN (SELECT imei FROM allowed_imeis)"
        return [r[0] for r in self.db.execute(sql, (PENDING,))]

    def pending(self, imei: str, limit: int) -> list[tuple[int, Position]]:
        rows = self.db.execute(
            "SELECT id, payload FROM messages WHERE status=? AND imei=? ORDER BY gps_time LIMIT ?",
            (PENDING, imei, limit)).fetchall()
        return [(i, _decode(p)) for i, p in rows]

    def mark_sent(self, ids: list[int]) -> None:
        now = int(time.time())
        with self.db:
            self.db.executemany("UPDATE messages SET status=?, sent_at=?, attempts=attempts+1, "
                                "last_error=NULL WHERE id=?", [(SENT, now, i) for i in ids])

    def mark_rejected(self, msg_id: int, reason: str) -> None:
        self.db.execute("UPDATE messages SET status=?, attempts=attempts+1, last_error=? WHERE id=?",
                        (REJECTED, reason, msg_id))

    def note_failure(self, imei: str, reason: str) -> None:
        self.db.execute("UPDATE messages SET attempts=attempts+1, last_error=? "
                        "WHERE status=? AND imei=?", (reason, PENDING, imei))

    def prune(self, keep_sent_days: int, max_pending_days: int, event_days: int = 30) -> dict:
        """Delete old sent/expired messages and old events; expire pending messages that
        were never deliverable. Returns {"deleted": n, "events_deleted": n,
        "expired": {imei: n}}."""
        now = int(time.time())
        cutoff = now - max_pending_days * 86400
        with self.db:
            expired = dict(self.db.execute(
                "SELECT imei, count(*) FROM messages WHERE status=? AND created_at < ? GROUP BY imei",
                (PENDING, cutoff)).fetchall())
            deleted = self.db.execute("DELETE FROM messages WHERE status IN (?, ?) AND created_at < ?",
                                      (SENT, EXPIRED, now - keep_sent_days * 86400)).rowcount
            self.db.execute("UPDATE messages SET status=?, last_error='too old, gave up' "
                            "WHERE status=? AND created_at < ?", (EXPIRED, PENDING, cutoff))
            events_deleted = self.db.execute("DELETE FROM events WHERE last_ts < ?",
                                             (now - event_days * 86400,)).rowcount
        return {"deleted": deleted, "events_deleted": events_deleted, "expired": expired}

    def stats(self) -> dict[str, dict[str, int]]:
        out: dict[str, dict[str, int]] = {}
        for imei, status, n in self.db.execute(
                "SELECT imei, status, count(*) FROM messages GROUP BY imei, status"):
            out.setdefault(imei, {})[status] = n
        return out

    def recent_errors(self, imei: str, limit: int = 5) -> list[dict]:
        return [{"gps_time": datetime.fromtimestamp(t, timezone.utc).isoformat(),
                 "status": s, "error": e}
                for t, s, e in self.db.execute(
                    "SELECT gps_time, status, last_error FROM messages "
                    "WHERE imei=? AND last_error IS NOT NULL ORDER BY gps_time DESC LIMIT ?",
                    (imei, limit))]

    # ---------- activity journal ----------

    def add_event(self, kind: str, level: str, message: str, imei: str | None = None,
                  data: dict | None = None, coalesce: float = 0) -> int:
        """Record an event. With `coalesce` > 0, an identical event (kind, IMEI, message)
        seen within that many seconds is counted on the existing row instead."""
        now = time.time()
        payload = json.dumps(data, default=str) if data is not None else None
        if coalesce > 0:
            row = self.db.execute(
                "SELECT id FROM events WHERE kind=? AND imei IS ? AND message=? AND last_ts > ? "
                "ORDER BY last_ts DESC LIMIT 1", (kind, imei, message, now - coalesce)).fetchone()
            if row:
                self.db.execute("UPDATE events SET repeats=repeats+1, last_ts=?, level=?, "
                                "data=coalesce(?, data) WHERE id=?", (now, level, payload, row[0]))
                return row[0]
        return self.db.execute(
            "INSERT INTO events(ts, last_ts, kind, level, imei, message, data) VALUES(?,?,?,?,?,?,?)",
            (now, now, kind, level, imei, message, payload)).lastrowid

    def events(self, limit: int = 100, before: tuple[float, int] | None = None,
               kinds: list[str] | None = None, levels: list[str] | None = None,
               imei: str | None = None, q: str | None = None) -> list[dict]:
        """Newest first (by last occurrence). `before` = (last_ts, id) of the last row seen."""
        where, args = [], []
        if before:
            where.append("(last_ts < ? OR (last_ts = ? AND id < ?))")
            args += [before[0], before[0], before[1]]
        if kinds:
            where.append(f"kind IN ({','.join('?' * len(kinds))})")
            args += kinds
        if levels:
            where.append(f"level IN ({','.join('?' * len(levels))})")
            args += levels
        if imei:   # its own events, and pushes that carried it among other Tags
            where.append("(imei = ? OR (imei IS NULL AND data LIKE ?))")
            args += [imei, f'%"{imei}"%']
        if q:
            where.append("(message LIKE ? OR imei LIKE ? OR data LIKE ?)")
            args += [f"%{q}%"] * 3
        sql = ("SELECT id, ts, last_ts, repeats, kind, level, imei, message, data FROM events"
               + (" WHERE " + " AND ".join(where) if where else "")
               + " ORDER BY last_ts DESC, id DESC LIMIT ?")
        return [{"id": i, "ts": t, "last_ts": lt, "repeats": r, "kind": k, "level": lv,
                 "imei": im, "message": m, "data": json.loads(d) if d else None}
                for i, t, lt, r, k, lv, im, m, d in self.db.execute(sql, (*args, limit))]

    def event_counts(self, since: float) -> dict[str, int]:
        return dict(self.db.execute(
            "SELECT level, sum(repeats) FROM events WHERE last_ts >= ? GROUP BY level", (since,)))

    def last_event_ts(self, kind: str | None = None) -> float | None:
        sql, args = "SELECT max(last_ts) FROM events", ()
        if kind:
            sql, args = sql + " WHERE kind=?", (kind,)
        return self.db.execute(sql, args).fetchone()[0]

    # ---------- monitoring queries ----------

    def last_wialon_outcome(self) -> dict[str, str]:
        """Per IMEI, the message of its newest Wialon event (survives restarts)."""
        return {imei: msg for imei, msg, _ in self.db.execute(
            "SELECT imei, message, max(last_ts) FROM events "
            "WHERE kind='wialon' AND imei IS NOT NULL GROUP BY imei")}

    def device_summary(self, since: int) -> dict[str, dict]:
        """Per IMEI: message counts by status, points received/sent since `since`, and the
        time of the last received and last delivered point."""
        out: dict[str, dict] = {}
        for (imei, last_rx, last_tx, rx, tx, pend, sent, rej, exp) in self.db.execute(
                "SELECT imei, max(created_at), max(sent_at), sum(created_at >= ?), "
                "sum(coalesce(sent_at, 0) >= ?), sum(status='pending'), sum(status='sent'), "
                "sum(status='rejected'), sum(status='expired') FROM messages GROUP BY imei",
                (since, since)):
            out[imei] = {"last_received_at": last_rx, "last_sent_at": last_tx,
                         "received_recent": rx, "sent_recent": tx,
                         "pending": pend, "sent": sent, "rejected": rej, "expired": exp}
        return out

    def period_report(self, start: int, end: int) -> dict[str, dict]:
        """Per IMEI, over [start, end]: points received from Jimi (by arrival time) and points
        delivered to Wialon (by delivery time), with the first and last of each."""
        out: dict[str, dict] = {}
        for (imei, rx, first_rx, last_rx, tx, first_tx, last_tx, refused, pending) in self.db.execute(
                "SELECT imei, sum(created_at BETWEEN :s AND :e), "
                "min(CASE WHEN created_at BETWEEN :s AND :e THEN created_at END), "
                "max(CASE WHEN created_at BETWEEN :s AND :e THEN created_at END), "
                "sum(coalesce(sent_at, 0) BETWEEN :s AND :e), "
                "min(CASE WHEN sent_at BETWEEN :s AND :e THEN sent_at END), "
                "max(CASE WHEN sent_at BETWEEN :s AND :e THEN sent_at END), "
                "sum(status='rejected' AND created_at BETWEEN :s AND :e), sum(status='pending') "
                "FROM messages GROUP BY imei", {"s": start, "e": end}):
            out[imei] = {"received": rx or 0, "first_received_at": first_rx, "last_received_at": last_rx,
                         "delivered": tx or 0, "first_delivered_at": first_tx, "last_delivered_at": last_tx,
                         "refused": refused or 0, "pending_now": pending or 0}
        return out

    def last_positions(self) -> dict[str, dict]:
        """The newest stored position of every IMEI."""
        rows = self.db.execute(
            "SELECT m.imei, m.payload, m.status FROM messages m JOIN "
            "(SELECT imei, max(gps_time) g FROM messages GROUP BY imei) x "
            "ON m.imei = x.imei AND m.gps_time = x.g")
        return {imei: _point(payload, status) for imei, payload, status in rows}

    def track(self, imei: str, since: int, limit: int = 5000) -> list[dict]:
        """Stored positions of one IMEI since `since`, oldest first, thinned to `limit`."""
        rows = self.db.execute(
            "SELECT payload, status FROM messages WHERE imei=? AND gps_time >= ? ORDER BY gps_time",
            (imei, since)).fetchall()
        if len(rows) > limit:
            step = len(rows) / limit
            rows = [rows[int(i * step)] for i in range(limit - 1)] + [rows[-1]]
        return [_point(p, s) for p, s in rows]

    def history_rows(self, imei: str, start: int, end: int) -> list[tuple]:
        """Raw stored messages of one IMEI between two times, oldest first (see history.point)."""
        return self.db.execute(
            "SELECT id, gps_time, payload, status, created_at, sent_at FROM messages "
            "WHERE imei=? AND gps_time BETWEEN ? AND ? ORDER BY gps_time", (imei, start, end)).fetchall()

    def throughput(self, since: int, bucket: int) -> list[dict]:
        """Points received and delivered per time bucket since `since`."""
        series: dict[int, dict] = {}
        for col, key in (("created_at", "received"), ("sent_at", "sent")):
            for b, n in self.db.execute(
                    f"SELECT ({col} / ?) * ?, count(*) FROM messages WHERE {col} >= ? GROUP BY 1",
                    (bucket, bucket, since)):
                series.setdefault(b, {"t": b, "received": 0, "sent": 0})[key] = n
        start = since // bucket * bucket
        return [series.get(t, {"t": t, "received": 0, "sent": 0})
                for t in range(start, int(time.time()) + 1, bucket)]


    # ---------- tag registry ----------

    def touch_tags(self, imeis) -> None:
        now = int(time.time())
        self.db.executemany("INSERT OR IGNORE INTO tags(imei, first_seen_at) VALUES(?, ?)",
                            [(i, now) for i in imeis])

    def set_label(self, imei: str, label: str) -> str:
        """Returns the previous label."""
        self.touch_tags([imei])
        old = self.db.execute("SELECT label FROM tags WHERE imei=?", (imei,)).fetchone()[0]
        self.db.execute("UPDATE tags SET label=? WHERE imei=?", (label or None, imei))
        return old or ""

    def update_jimi(self, imei: str, name: str | None, online: bool | None,
                    battery: float | None, expired: bool | None) -> None:
        self.touch_tags([imei])
        self.db.execute(
            "UPDATE tags SET jimi_name=coalesce(?, jimi_name), jimi_seen_at=?, jimi_online=?, "
            "jimi_battery=coalesce(?, jimi_battery), jimi_expired=? WHERE imei=?",
            (name or None, int(time.time()), None if online is None else int(online), battery,
             None if expired is None else int(expired), imei))

    def set_wialon_link(self, imei: str, link: str, detail: str | None = None) -> str:
        """Record a definitive answer from Wialon. Returns the previous link state."""
        self.touch_tags([imei])
        now = int(time.time())
        prev = self.db.execute("SELECT wialon_link FROM tags WHERE imei=?", (imei,)).fetchone()[0]
        self.db.execute(
            "UPDATE tags SET wialon_link=?, wialon_checked_at=?, wialon_detail=?, "
            "wialon_linked_at = CASE WHEN ?='linked' THEN ? ELSE wialon_linked_at END WHERE imei=?",
            (link, now, detail, link, now, imei))
        return prev

    def tags(self) -> dict[str, dict]:
        cols = ("imei", "first_seen_at", "label", "jimi_name", "jimi_seen_at", "jimi_online",
                "jimi_battery", "jimi_expired", "wialon_link", "wialon_checked_at", "wialon_detail",
                "wialon_linked_at")
        return {r[0]: dict(zip(cols, r)) for r in
                self.db.execute(f"SELECT {', '.join(cols)} FROM tags")}

    def latest_gps_time(self, imei: str) -> datetime | None:
        row = self.db.execute("SELECT max(gps_time) FROM messages WHERE imei=?", (imei,)).fetchone()
        return datetime.fromtimestamp(row[0], timezone.utc) if row and row[0] else None


def _point(payload: str, status: str) -> dict:
    d = json.loads(payload)
    p = d.get("params") or {}
    return {"t": d["time"], "lat": d.get("lat"), "lon": d.get("lon"), "speed": d.get("speed"),
            "course": d.get("course"), "status": status, "pos_type": p.get("pos_type"),
            "confidence": p.get("confidence"), "battery": p.get("battery")}


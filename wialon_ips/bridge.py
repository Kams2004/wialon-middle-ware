"""Jimi -> Wialon bridge.

Positions enter the SQLite outbox in one of two ways:

  webhook Jimi pushes Tag positions to POST /api/v1/tag/data/push; `ingest()`
          validates them and stores them immediately. Jimi does not retry
          failed pushes, so receiving never waits for Wialon.

  hybrid  (JIMI_MODE=hybrid) polls like `poll` while the webhook waits on standby;
          the first push containing one of our Tags (an IMEI already known from
          polling) switches polling off for good (persisted), so the cut-over to
          the webhook needs no redeploy.

  poller  (JIMI_MODE=poll or hybrid) every `poll_interval`: one
          jimi.user.device.location.list call for all devices; for each device
          whose latest gpsTime moved past its cursor, fetch jimi.device.track.list
          since (cursor - overlap) so intermediate points are not lost, and
          enqueue everything (duplicates are ignored).

and a single sender loop delivers the outbox to Wialon:

  sender  drains pending messages per IMEI, oldest first, over Wialon IPS
          (#D# for one message, #B# black box for several). Failures are
          classified so one bad unit or message never blocks the rest:
            - unit unknown to Wialon  -> keep data, retry that unit every `unit_retry` s
            - network problem         -> keep data, exponential backoff per unit
            - message refused         -> mark that message rejected, continue
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from . import protocol
from .client import IPSGateway, IPSLoginError, IPSNetworkError, probe_login
from .jimi import JimiClient, JimiError, parse_time
from .protocol import Position
from .users import actor
from .store import LINKED, NOT_LINKED, Store

log = logging.getLogger(__name__)

POS_TYPES = {"1": "GPS", "2": "LBS", "3": "WIFI", "5": "BEACON"}
MAX_TRACK_WINDOW = timedelta(days=7)
MAX_AGE = timedelta(days=30)        # pushed points older than this are refused
AUTO_MODES = ("off", "prefixes", "all")
MAX_FUTURE = timedelta(days=1)      # ...and points this far in the future


# ---------- Jimi record -> Position ----------

def _num(v) -> float | None:
    try:
        return None if v in (None, "") else float(v)
    except (TypeError, ValueError):
        return None


def to_position(rec: dict, latest: bool = False) -> Position | None:
    """Convert a Jimi location/track record. Returns None when it has no usable fix."""
    lat, lng = _num(rec.get("lat")), _num(rec.get("lng"))
    t = parse_time(rec.get("gpsTime"))
    if t is None or lat is None or lng is None or (lat == 0 and lng == 0):
        return None

    speed = _num(rec.get("gpsSpeed", rec.get("speed")))
    speed = None if speed is None or speed < 0 else round(speed)   # Tags report -1
    course = _num(rec.get("direction", rec.get("directions")))
    course = None if speed is None or course is None or course < 0 else round(course) % 360

    params: dict[str, int | float | str] = {}
    pos_type = rec.get("posType", rec.get("positionType"))
    if pos_type is not None:
        params["pos_type"] = POS_TYPES.get(str(pos_type), str(pos_type))
    # Tags report their accuracy level (1-3) as "confidence", or as gpsNum in pushes
    conf = _num(rec.get("confidence"))
    if conf is None and pos_type is not None and str(pos_type) in ("5", "BEACON"):
        conf = _num(rec.get("gpsNum"))
    if conf is not None:
        params["confidence"] = int(conf)
    if (mode := rec.get("gpsMode")) is not None:
        params["gps_mode"] = int(mode)   # 0 real-time, 1 re-uploaded
    if latest:
        battery = _num(rec.get("batteryPowerVal")) or _num(rec.get("electQuantity"))
        if battery is not None:
            params["battery"] = battery
        if rec.get("accStatus") not in (None, ""):
            params["acc"] = int(rec["accStatus"] in ("1", "ON"))
        if rec.get("status") not in (None, ""):
            params["online"] = int(rec["status"] == "1")

    return Position(time=t, lat=lat, lon=lng, speed=speed, course=course, params=params)


# ---------- bridge ----------

@dataclass
class DeviceState:
    imei: str
    name: str = ""
    last_gps_time: datetime | None = None
    unit: str = "unknown"          # ok | not_in_wialon | network_error | unknown
    last_error: str | None = None
    next_attempt: float = 0.0
    backoff: float = 0.0
    last_sent_at: datetime | None = None
    last_received_at: datetime | None = None


@dataclass
class BridgeConfig:
    poll_interval: float = 180
    backfill_hours: float = 24         # history fetched for a device seen for the first time
    overlap_minutes: float = 120       # re-read window, catches late re-uploaded points
    batch_size: int = 50
    unit_retry: float = 600            # retry interval for units missing in Wialon
    max_backoff: float = 300
    keep_sent_days: int = 7
    max_pending_days: int = 30
    event_days: int = 30               # how long the activity journal is kept
    heartbeat_interval: float = 60     # lets the next start see how long the service was down
    # webhook mode with Jimi API credentials: every `reconcile_interval` s (and shortly
    # after start) compare with the Jimi API and fetch what the webhook missed; 0 = off
    reconcile_interval: float = 1800
    reconcile_first_delay: float = 20
    # test every allowed Tag's Wialon login this often (separate connection, no data)
    link_check_interval: float = 6 * 3600
    link_check_first_delay: float = 60
    stall_after: float = 300           # /health fails when the sender loop is stuck this long


class JimiBridge:
    def __init__(self, jimi: JimiClient | None, gateway: IPSGateway, store: Store,
                 config: BridgeConfig | None = None, mode: str | None = None):
        """`jimi` is only needed for polling; pass None in webhook mode.
        mode: webhook | poll | hybrid (default: poll when `jimi` is given, else webhook)."""
        self._mode = mode or ("poll" if jimi else "webhook")
        self.jimi, self.gateway, self.store = jimi, gateway, store
        self.cfg = config or BridgeConfig()
        self.devices: dict[str, DeviceState] = {}
        self.last_poll_at: datetime | None = None
        self.last_poll_ok_at: datetime | None = None
        self.last_poll_error: str | None = None
        self._poll_failures = 0
        self._last_prune = 0.0
        self._wake = asyncio.Event()
        self._poll_now = asyncio.Event()
        self._tasks: list[asyncio.Task] = []
        self.webhook = {"requests": 0, "accepted": 0, "duplicates": 0, "invalid": 0,
                        "last_at": None}
        self.recent_pushes: deque[dict] = deque(maxlen=20)
        self._warned_unknown: set[str] = set()
        # hybrid: set once Jimi pushes one of our Tags; persisted across restarts
        self.webhook_live_since: str | None = (store.get_json("webhook_live") or {}).get("since")
        self.started_at: datetime | None = None
        self._last_heartbeat = 0.0
        self._loop_beat = time.monotonic()
        self._force_reconcile = False
        # set after an outage (or on request): the next Jimi API check re-reads every
        # Tag's history from this time, not just after its newest stored point
        self._recover_since: datetime | None = None
        self._link_now = asyncio.Event()
        self.last_reconcile_at: datetime | None = None
        self.last_link_check_at: datetime | None = None

    # ---------- activity journal ----------

    def event(self, kind: str, level: str, message: str, imei: str | None = None,
              data: dict | None = None, coalesce: float = 0) -> None:
        """Record an activity for the monitoring page. Never lets a journal problem
        disturb receiving or sending."""
        who = actor.get()
        if who and kind in ("admin", "access"):   # changes made from the dashboard name their author
            message = f"{message} · by {who['username']}"
            data = {**(data or {}), "by": who["username"]}
        try:
            self.store.add_event(kind, level, message, imei, data, coalesce)
        except Exception:
            log.exception("could not record event %r", message)

    def _heartbeat(self, clean_stop: bool = False) -> None:
        if clean_stop or time.time() - self._last_heartbeat >= self.cfg.heartbeat_interval:
            self._last_heartbeat = time.time()
            self.store.set_json("heartbeat", {"at": self._last_heartbeat, "clean_stop": clean_stop})

    def _note_downtime(self) -> None:
        """At start-up: record how long the service was not running."""
        hb = self.store.get_json("heartbeat")
        if not hb or "at" not in hb:
            return
        gap = time.time() - hb["at"]
        if gap < max(3 * self.cfg.heartbeat_interval, 120):
            return
        since = datetime.fromtimestamp(hb["at"], timezone.utc)
        how = "was stopped" if hb.get("clean_stop") else "stopped unexpectedly (crash, kill or reboot)"
        recover = self.jimi is not None and self.cfg.reconcile_interval > 0
        self.event("system", "error",
                   f"Service {how} at {since:%Y-%m-%d %H:%M} UTC and was down for {_duration(gap)}; "
                   + ("the missed points will be fetched from the Jimi API" if recover
                      else "Jimi pushes during that time were not received"),
                   data={"down_since": since.isoformat(), "seconds": round(gap)})
        if recover:
            self._recover_since = since

    @property
    def mode(self) -> str:
        return self._mode

    @property
    def polling_active(self) -> bool:
        if self.jimi is None:
            return False
        return not (self._mode == "hybrid" and self.webhook_live_since)

    def _maybe_go_live(self, imeis) -> None:
        """Hybrid: a push for a Tag we already know from polling means Jimi's webhook is live."""
        if self._mode != "hybrid" or self.webhook_live_since:
            return
        known = [i for i in imeis if self.store.cursor(i) is not None]
        if not known:
            return
        self.webhook_live_since = datetime.now(timezone.utc).isoformat()
        self.store.set_json("webhook_live", {"since": self.webhook_live_since, "first_imei": known[0]})
        self.event("system", "warning", "Jimi webhook is live: polling the Jimi API is switched off",
                   known[0])
        log.warning("Jimi webhook is live (first push for our Tag %s): polling the Jimi API is "
                    "now switched off", known[0])

    def allow_imei(self, imei: str, source: str = "manual") -> bool:
        added = self.store.allow([imei], source) > 0
        self._warned_unknown.discard(imei)
        self._wake.set()
        if added:
            self.event("admin", "info", "Added to the allowlist: its positions will be sent to Wialon",
                       imei, {"source": source})
        return added

    # ---------- automatic approval ----------
    # Jimi's webhook carries no credentials, so "every IMEI that arrives" is only trusted when an
    # admin chooses it; IMEI ranges (prefixes) limit automatic approval to our own Tag batches.

    def auto_allow_rule(self) -> dict:
        rule = self.store.get_json("auto_allow") or {}
        mode = rule.get("mode") if rule.get("mode") in AUTO_MODES else "off"
        return {"mode": mode, "prefixes": [p for p in rule.get("prefixes", []) if isinstance(p, str)]}

    @staticmethod
    def rule_matches(imei: str, rule: dict) -> str | None:
        """Why this IMEI is approved automatically under `rule`, or None."""
        if rule["mode"] == "all":
            return "auto: every Tag Jimi pushes"
        if rule["mode"] == "prefixes":
            for p in rule["prefixes"]:
                if imei.startswith(p):
                    return f"auto: IMEI starts with {p}"
        return None

    def set_auto_allow(self, mode: str, prefixes: list[str]) -> list[str]:
        """Change the rule and apply it to the Tags already waiting; returns the IMEIs approved now."""
        prefixes = sorted({p.strip() for p in prefixes if p.strip()})
        rule = {"mode": mode, "prefixes": prefixes}
        self.store.set_json("auto_allow", rule)
        what = {"off": "off: new Tags are approved by hand",
                "prefixes": f"IMEIs starting with {', '.join(prefixes) or '(none)'}",
                "all": "every Tag Jimi pushes"}[mode]
        self.event("admin", "warning" if mode == "all" else "info", f"Automatic approval set to {what}")
        added = []
        for w in self.store.waiting_approval():
            if (why := self.rule_matches(w["imei"], rule)) and self.allow_imei(w["imei"], why):
                added.append(w["imei"])
        return added

    def approve(self, imeis: list[str]) -> list[str]:
        return [i for i in imeis if self.allow_imei(i, "approved")]

    def ignore(self, imeis: list[str], by: str | None) -> int:
        n = self.store.ignore(imeis, by)
        for i in imeis:
            self.event("admin", "info", "Marked as not ours: kept, never sent, no longer proposed", i)
        return n

    def unignore(self, imei: str) -> bool:
        done = self.store.unignore(imei)
        if done:
            self.event("admin", "info", "No longer marked as not ours: proposed for approval again", imei)
        return done

    @staticmethod
    def suggest_prefixes(imeis) -> list[dict]:
        """IMEI ranges (first 9 digits) shared by at least two of these Tags."""
        counts: dict[str, int] = {}
        for i in imeis:
            if len(i) >= 12:
                counts[i[:9]] = counts.get(i[:9], 0) + 1
        return [{"prefix": p, "tags": n} for p, n in sorted(counts.items(), key=lambda x: -x[1]) if n >= 2]

    def disallow_imei(self, imei: str) -> bool:
        removed = self.store.disallow(imei)
        if removed:
            self.event("admin", "warning", "Removed from the allowlist: no longer sent to Wialon", imei)
        return removed

    def set_label(self, imei: str, label: str) -> None:
        old = self.store.set_label(imei, label)
        if old != label:
            self.event("admin", "info", f"Renamed from {old!r} to {label!r}" if old else f"Named {label!r}",
                       imei)

    # ---------- Wialon link ----------

    def _mark_link(self, imei: str, link: str, detail: str | None = None) -> None:
        """Record whether Wialon has a Wialon IPS unit for this Tag; journal changes."""
        try:
            prev = self.store.set_wialon_link(imei, link, detail)
        except Exception:
            log.exception("could not record the Wialon link of %s", imei)
            return
        if prev == link:
            return
        if link == LINKED:
            self.event("wialon", "info", "Linked: Wialon accepts this Tag's login", imei)
            st = self._state(imei)
            st.next_attempt = 0.0          # send what is waiting without delay
            self._wake.set()
        elif prev == LINKED:
            self.event("wialon", "error", "No longer linked: Wialon now refuses this Tag's login "
                       "(unit deleted or its unique ID / device type changed?)", imei, {"answer": detail})

    async def check_wialon_links(self, imeis: list[str] | None = None) -> dict[str, str]:
        """Test the Wialon login of allowed Tags on a separate connection (no data is sent).
        Only allowed IMEIs are ever tried: Wialon logs in by unique ID across the whole
        hosting, so another IMEI could be someone else's unit."""
        allowed = {a["imei"] for a in self.store.allowed()}
        targets = [i for i in (imeis if imeis is not None else sorted(allowed)) if i in allowed]
        results: dict[str, str] = {}
        sem = asyncio.Semaphore(4)

        async def one(imei: str) -> None:
            conn = self.gateway.devices.get(imei)
            if conn is not None and conn.connected:     # already logged in: no second login
                self._mark_link(imei, LINKED, "logged in")
                results[imei] = LINKED
                return
            async with sem:
                try:
                    resp = await probe_login(self.gateway.host, self.gateway.port, imei)
                except IPSNetworkError as e:
                    results[imei] = "unreachable"
                    self.event("wialon", "warning", "Wialon link check: server unreachable", imei,
                               {"error": str(e)}, coalesce=3600)
                    return
            link = LINKED if resp.ok else NOT_LINKED
            self._mark_link(imei, link, resp.meaning)
            results[imei] = link

        await asyncio.gather(*(one(i) for i in targets))
        self.last_link_check_at = datetime.now(timezone.utc)
        counts = {k: sum(1 for v in results.values() if v == k) for k in (LINKED, NOT_LINKED, "unreachable")}
        if results:
            self.event("wialon", "warning" if counts[NOT_LINKED] or counts["unreachable"] else "info",
                       f"Checked the Wialon link of {len(results)} Tag(s): {counts[LINKED]} linked, "
                       f"{counts[NOT_LINKED]} not linked"
                       + (f", {counts['unreachable']} unreachable" if counts["unreachable"] else ""),
                       data={"not_linked": sorted(i for i, v in results.items() if v == NOT_LINKED)})
        return results

    def trigger_link_check(self) -> None:
        self._link_now.set()

    async def _link_loop(self) -> None:
        await asyncio.sleep(self.cfg.link_check_first_delay)
        while True:
            try:
                horizon = time.time() - self.cfg.link_check_interval
                due = [i for i, t in self.store.tags().items()
                       if (t["wialon_checked_at"] or 0) < horizon]
                if self._link_now.is_set():
                    due = None                    # on demand: every allowed Tag
                self._link_now.clear()
                if due is None or due:
                    await self.check_wialon_links(due)
            except Exception:
                log.exception("Wialon link check failed")
            try:
                await asyncio.wait_for(self._link_now.wait(), min(self.cfg.link_check_interval, 900))
            except asyncio.TimeoutError:
                pass

    def reset_webhook_live(self) -> None:
        """Hybrid: resume polling (e.g. if Jimi stopped pushing)."""
        self.webhook_live_since = None
        self.store.set_json("webhook_live", {})
        self._poll_now.set()
        self.event("admin", "warning", "Polling the Jimi API resumed")

    def _state(self, imei: str) -> DeviceState:
        return self.devices.setdefault(imei, DeviceState(imei))

    # ---------- webhook ----------

    def ingest(self, records: list, sender: str | None = None) -> dict:
        """Validate and store pushed records. Returns counts; never talks to Wialon."""
        now = datetime.now(timezone.utc)
        by_imei: dict[str, list[Position]] = {}
        invalid: list[str] = []
        for rec in records:
            imei = str(rec.get("imei") or "").strip() if isinstance(rec, dict) else ""
            if not (imei.isdigit() and 5 <= len(imei) <= 20):
                invalid.append(f"bad imei {imei!r}")
                continue
            try:
                pos = to_position(rec)
            except (TypeError, ValueError, OverflowError, OSError) as e:
                invalid.append(f"{imei}: {e}")
                continue
            if pos is None or not (-90 <= pos.lat <= 90 and -180 <= pos.lon <= 180):
                invalid.append(f"{imei}: no valid position")
                continue
            if not (now - MAX_AGE <= pos.time <= now + MAX_FUTURE):
                invalid.append(f"{imei}: time out of range {pos.time.isoformat()}")
                continue
            by_imei.setdefault(imei, []).append(pos)

        accepted = 0
        rule = self.auto_allow_rule() if by_imei else None
        for imei, positions in by_imei.items():
            if (not self.store.is_allowed(imei) and rule["mode"] != "off" and not self.store.is_ignored(imei)
                    and (why := self.rule_matches(imei, rule))):
                self.allow_imei(imei, why)              # journaled; the sender is woken
            if not self.store.is_allowed(imei) and imei not in self._warned_unknown:
                self._warned_unknown.add(imei)
                self.event("webhook", "warning", "New Tag pushed by Jimi, not on the allowlist: kept, "
                           "waiting for approval on the Tags page", imei, coalesce=86400)
                log.warning("push for IMEI %s, which is not on the allowlist: kept but NOT sent "
                            "to Wialon (add it with scripts/allow-imei.sh if it is one of our Tags)",
                            imei)
            accepted += self.store.enqueue(imei, positions)
            self.store.touch_tags([imei])
            st = self._state(imei)
            st.last_received_at = now
            latest = max(p.time for p in positions)
            if st.last_gps_time is None or latest > st.last_gps_time:
                st.last_gps_time = latest
        valid = sum(len(v) for v in by_imei.values())
        result = {"received": len(records), "accepted": accepted,
                  "duplicates": valid - accepted, "invalid": len(invalid)}

        self.webhook["requests"] += 1
        self.webhook["last_at"] = now
        for k in ("accepted", "duplicates", "invalid"):
            self.webhook[k] += result[k]
        self.recent_pushes.appendleft({"at": now, **result, "errors": invalid[:10],
                                       "imeis": sorted(by_imei)[:50]})
        per_imei = {i: len(v) for i, v in sorted(by_imei.items())}
        self.event("webhook", "warning" if invalid else "info",
                   f"Jimi push: {len(records)} point(s), {accepted} new, "
                   f"{result['duplicates']} duplicate, {len(invalid)} invalid",
                   next(iter(per_imei)) if len(per_imei) == 1 else None,
                   {"from": sender, "tags": per_imei, "errors": invalid[:10]})
        if invalid:
            log.warning("webhook: %d invalid record(s), e.g. %s", len(invalid), invalid[:3])
        log.info("webhook: %d received, %d new, %d duplicate, %d invalid",
                 result["received"], accepted, result["duplicates"], len(invalid))
        self._maybe_go_live(by_imei)
        if accepted:
            self._wake.set()
        return result

    def note_unrecognized(self, sender: str, content_type: str, body: bytes) -> None:
        """Record a push that held no positions (e.g. Jimi's "Verify"), for inspection."""
        self.webhook["requests"] += 1
        self.webhook["last_at"] = datetime.now(timezone.utc)
        self.recent_pushes.appendleft({
            "at": self.webhook["last_at"], "received": 0, "accepted": 0, "duplicates": 0,
            "invalid": 0, "imeis": [], "errors": [],
            "unrecognized": {"from": sender, "content_type": content_type,
                             "body": body[:1000].decode(errors="replace")}})
        self.event("webhook", "warning", "Request without positions answered 'success' "
                   "(Jimi verification or unknown format)",
                   data={"from": sender, "content_type": content_type,
                         "body": body[:500].decode(errors="replace")})

    def housekeeping(self) -> None:
        self._heartbeat()
        if time.time() - self._last_prune > 86400:
            r = self.store.prune(self.cfg.keep_sent_days, self.cfg.max_pending_days,
                                 self.cfg.event_days)
            self._last_prune = time.time()
            for imei, n in r["expired"].items():
                self.event("wialon", "error", f"{n} point(s) never delivered after "
                           f"{self.cfg.max_pending_days} days: given up", imei)
            if r["deleted"] or r["events_deleted"]:
                self.event("system", "info", f"Housekeeping: removed {r['deleted']} old delivered "
                           f"point(s) and {r['events_deleted']} old event(s)")

    # ---------- polling ----------

    async def poll_once(self, reconcile: bool = False) -> int:
        """One polling cycle. Returns the number of new messages queued.
        reconcile=True: the webhook is live; this is a check for points it missed."""
        self.last_poll_at = datetime.now(timezone.utc)
        locations = await self.jimi.latest_locations()
        new_tags = self.store.allow([l["imei"] for l in locations if l.get("imei")], "jimi")
        if new_tags:
            log.info("%d Tag(s) from the Jimi account added to the allowlist", new_tags)
            self.event("admin", "info", f"{new_tags} Tag(s) from the Jimi account added to the allowlist")
        queued = 0
        per_tag: dict[str, int] = {}
        for loc in locations:
            imei = loc.get("imei")
            if not imei:
                continue
            try:
                n = await self._sync_device(loc)
                queued += n
                if n:
                    per_tag[imei] = n
            except Exception as e:  # one device must never stop the others
                log.exception("[%s] sync failed", imei)
                self._state(imei).last_error = f"jimi sync: {e}"
                self.event("poll", "error", f"Jimi sync failed: {e}", imei, coalesce=3600)
        self.last_poll_ok_at = datetime.now(timezone.utc)
        self.last_poll_error = None
        if reconcile:
            self.last_reconcile_at = self.last_poll_ok_at
            if queued:
                self.event("poll", "warning", f"Recovered {queued} point(s) the webhook missed, "
                           f"from the Jimi API ({len(per_tag)} Tag(s))", data={"tags": per_tag})
            else:
                self.event("poll", "info", f"Checked the Jimi API ({len(locations)} Tags): "
                           "nothing missed by the webhook", coalesce=6 * 3600)
        elif queued:
            self.event("poll", "info", f"Polled the Jimi API: {len(locations)} Tag(s), "
                       f"{queued} new point(s)", data={"tags": per_tag})
        else:
            self.event("poll", "info", "Polled the Jimi API: no new points", coalesce=3600)

        if queued:
            self._wake.set()
        return queued

    async def _sync_device(self, loc: dict) -> int:
        imei = loc["imei"]
        st = self._state(imei)
        st.name = loc.get("deviceName") or st.name
        battery = _num(loc.get("batteryPowerVal")) or _num(loc.get("electQuantity"))
        self.store.update_jimi(imei, loc.get("deviceName"),
                               None if loc.get("status") in (None, "") else str(loc["status"]) == "1",
                               battery, str(loc.get("expireFlag", "1")) == "0")
        if str(loc.get("expireFlag", "1")) == "0":
            st.last_error = "device subscription expired in Jimi"
            return 0
        latest = to_position(loc, latest=True)
        if latest is None:
            return 0
        st.last_gps_time = latest.time

        # what we already hold, from polling (cursor) or from the webhook (stored points)
        cursor = self.store.cursor(imei)
        stored = self.store.latest_gps_time(imei)
        if stored and (cursor is None or stored > cursor):
            cursor = stored
        if self._recover_since and (cursor is None or self._recover_since < cursor):
            cursor = self._recover_since          # re-read the outage window
        elif cursor and latest.time <= cursor:
            return 0

        now = datetime.now(timezone.utc)
        begin = (cursor - timedelta(minutes=self.cfg.overlap_minutes) if cursor
                 else now - timedelta(hours=self.cfg.backfill_hours))
        begin = max(begin, now - MAX_AGE)
        end = now - timedelta(seconds=5)   # Jimi wants end_time strictly in the past

        positions: list[Position] = []
        track_ok = True
        try:
            start = begin
            while start < end:
                stop = min(start + MAX_TRACK_WINDOW, end)
                positions += [p for rec in await self.jimi.track(imei, start, stop)
                              if (p := to_position(rec))]
                start = stop
        except JimiError as e:
            track_ok = False
            log.warning("[%s] track history unavailable (%s); sending latest point only", imei, e)
            self.event("poll", "warning", f"Jimi track history unavailable: {e}", imei, coalesce=3600)

        # latest first: it carries battery/status, and for the same timestamp the
        # first stored record wins (the track copy of that point is then ignored)
        new = self.store.enqueue(imei, [latest, *positions])
        if track_ok:   # otherwise the same window is retried next cycle
            self.store.set_cursor(imei, latest.time)
        if new:
            log.info("[%s] queued %d new position(s) up to %s", imei, new, latest.time.isoformat())
        return new

    async def _poll_loop(self) -> None:
        announced = False
        next_reconcile = time.monotonic() + self.cfg.reconcile_first_delay
        while True:
            if not self.polling_active:
                if not announced:
                    log.info("polling on standby: data now arrives by webhook")
                    announced = True
                if self._force_reconcile:
                    self._force_reconcile, next_reconcile = False, 0.0
                if self.cfg.reconcile_interval > 0 and time.monotonic() >= next_reconcile:
                    await self._reconcile()
                    next_reconcile = time.monotonic() + self.cfg.reconcile_interval
                wait = self.cfg.poll_interval
                if self.cfg.reconcile_interval > 0:
                    wait = max(1.0, min(wait, next_reconcile - time.monotonic()))
                self._poll_now.clear()
                try:
                    await asyncio.wait_for(self._poll_now.wait(), wait)
                except asyncio.TimeoutError:
                    pass
                continue
            announced = False
            try:
                await self.poll_once()
                self._poll_failures = 0
                delay = self.cfg.poll_interval
            except Exception as e:
                self._poll_failures += 1
                self.last_poll_error = str(e)
                delay = min(self.cfg.poll_interval, 30 * 2 ** min(self._poll_failures, 5))
                log.error("jimi poll failed (%d in a row): %s; next try in %.0fs",
                          self._poll_failures, e, delay)
                self.event("poll", "error", f"Jimi API poll failed: {e}", coalesce=3600)
            self._poll_now.clear()
            try:
                await asyncio.wait_for(self._poll_now.wait(), delay)
            except asyncio.TimeoutError:
                pass

    def trigger_poll(self) -> None:
        self._poll_now.set()

    def trigger_reconcile(self, since: datetime | None = None) -> None:
        """Check the Jimi API now; with `since`, re-read every Tag's history from then."""
        if since is not None:
            self._recover_since = max(since, datetime.now(timezone.utc) - MAX_AGE)
        self._force_reconcile = True
        self._poll_now.set()

    async def _reconcile(self) -> None:
        try:
            await self.poll_once(reconcile=True)
            self._recover_since = None
            self.last_poll_error = None
        except Exception as e:
            hint = (" (the Jimi account login was refused: check JIMI_ACCOUNT and JIMI_PASSWORD / "
                    "JIMI_PASSWORD_MD5 in .env)" if "oauth.token.get" in str(e) else "")
            self.last_poll_error = f"{e}{hint}"
            log.error("Jimi API check failed: %s%s", e, hint)
            self.event("poll", "error", f"Jimi API check failed: {e}{hint}", coalesce=3600)

    # ---------- sending ----------

    async def drain(self, imei: str) -> None:
        st = self._state(imei)
        was = st.unit
        sent: list[datetime] = []
        try:
            await self._drain(imei, st, sent)
        finally:
            if sent:
                if was == "network_error":
                    self.event("wialon", "info", "Wialon reachable again", imei)
                self.event("wialon", "info", f"Delivered {len(sent)} point(s) to Wialon", imei,
                           {"first": min(sent).isoformat(), "last": max(sent).isoformat()})

    async def _drain(self, imei: str, st: DeviceState, sent: list[datetime]) -> None:
        conn = self.gateway.device(imei)
        while batch := self.store.pending(imei, self.cfg.batch_size):
            ids = [i for i, _ in batch]
            try:
                if len(batch) == 1:
                    if await self._send_single(conn, *batch[0]):
                        sent.append(batch[0][1].time)
                else:
                    resp = await conn.transmit(protocol.black_box([p for _, p in batch]))
                    if resp.ok and int(resp.code) == len(batch):
                        self.store.mark_sent(ids)
                        sent += [p.time for _, p in batch]
                    else:
                        # partial or refused black box: isolate the bad message(s)
                        log.warning("[%s] black box answer %s for %d msgs, sending one by one",
                                    imei, resp.meaning, len(batch))
                        for msg_id, pos in batch:
                            if await self._send_single(conn, msg_id, pos):
                                sent.append(pos.time)
            except IPSLoginError as e:
                self._mark_link(imei, NOT_LINKED, str(e))
                self.store.note_failure(imei, str(e))
                if st.unit != "not_in_wialon":
                    log.warning("[%s] %s — create a Wialon IPS unit with this unique ID; "
                                "data is kept and will be sent once it exists", imei, e)
                st.unit, st.last_error = "not_in_wialon", str(e)
                st.next_attempt = time.monotonic() + self.cfg.unit_retry
                self.event("wialon", "error", "Wialon refused the login: no Wialon IPS unit with "
                           "this unique ID (or wrong password); points are kept", imei,
                           {"answer": str(e), "pending": self.store.stats().get(imei, {}).get("pending")},
                           coalesce=6 * 3600)
                return
            except (IPSNetworkError, ValueError) as e:
                self.store.note_failure(imei, f"network: {e}")
                await conn.close()
                st.backoff = min(max(st.backoff * 2, 5), self.cfg.max_backoff)
                st.unit, st.last_error = "network_error", str(e)
                st.next_attempt = time.monotonic() + st.backoff
                log.warning("[%s] Wialon unreachable (%s), retry in %.0fs", imei, e, st.backoff)
                self.event("wialon", "warning", "Wialon IPS server unreachable; will retry", imei,
                           {"error": str(e)}, coalesce=3600)
                return
            self._loop_beat = time.monotonic()
            if st.unit != "ok":
                self._mark_link(imei, LINKED, "delivering")
                log.info("[%s] delivering to Wialon", imei)
            st.unit, st.backoff, st.last_error = "ok", 0.0, None
            st.last_sent_at = datetime.now(timezone.utc)

    async def _send_single(self, conn, msg_id: int, pos: Position) -> bool:
        resp = await conn.transmit(protocol.data(pos))
        if resp.ok:
            self.store.mark_sent([msg_id])
            return True
        log.warning("[%s] Wialon refused message at %s: %s",
                    conn.imei, pos.time.isoformat(), resp.meaning)
        self.store.mark_rejected(msg_id, f"wialon: {resp.meaning}")
        self.event("wialon", "warning", f"Wialon refused a point: {resp.meaning}", conn.imei,
                   {"gps_time": pos.time.isoformat()}, coalesce=3600)
        return False

    async def send_pending(self) -> None:
        now = time.monotonic()
        due = [imei for imei in self.store.imeis_with_pending(allowed_only=True)
               if self._state(imei).next_attempt <= now]
        results = await asyncio.gather(*(self.drain(i) for i in due), return_exceptions=True)
        for imei, r in zip(due, results):
            if isinstance(r, Exception):
                log.error("[%s] unexpected send error: %r", imei, r)
                self._state(imei).last_error = repr(r)
                self.event("wialon", "error", f"Unexpected send error: {r!r}", imei, coalesce=3600)

    async def _send_loop(self) -> None:
        while True:
            self._loop_beat = time.monotonic()
            try:
                self.housekeeping()
                await self.send_pending()
            except Exception:
                log.exception("sender cycle failed")
            self._wake.clear()
            try:
                await asyncio.wait_for(self._wake.wait(), 15)
            except asyncio.TimeoutError:
                pass

    # ---------- lifecycle / status ----------

    def start(self) -> None:
        self.started_at = datetime.now(timezone.utc)
        try:
            self._note_downtime()
            self._heartbeat()
        except Exception:
            log.exception("could not read the heartbeat")
        self.event("system", "info", f"Bridge started ({self.mode} mode, "
                   f"polling {'on' if self.polling_active else 'off'})")
        self._tasks = [asyncio.create_task(self._send_loop(), name="wialon-send"),
                       asyncio.create_task(self._link_loop(), name="wialon-link-check")]
        if self.jimi:
            self._tasks.append(asyncio.create_task(self._poll_loop(), name="jimi-poll"))

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []
        self.event("system", "warning", "Bridge stopped")
        try:
            self._heartbeat(clean_stop=True)
        except Exception:
            log.exception("could not write the heartbeat")

    def liveness_problem(self) -> str | None:
        """Why the bridge is not working (a background task died or the sender is
        stuck), or None. Drives /health, which the watchdog uses to restart it."""
        for t in self._tasks:
            if t.done():
                exc = None if t.cancelled() else t.exception()
                return f"background task {t.get_name()} stopped" + (f": {exc!r}" if exc else "")
        stalled = time.monotonic() - self._loop_beat
        if self._tasks and stalled > self.cfg.stall_after:
            return f"sender loop stuck for {stalled:.0f}s"
        return None

    def status(self) -> dict:
        counts = self.store.stats()
        imeis = sorted(set(self.devices) | set(counts))
        return {
            "mode": self.mode,
            "polling_active": self.polling_active,
            "webhook_live_since": self.webhook_live_since,
            "webhook": self.webhook,
            "last_poll_at": self.last_poll_at,
            "last_poll_ok_at": self.last_poll_ok_at,
            "last_poll_error": self.last_poll_error,
            "devices": [{
                "imei": i,
                "name": self._state(i).name,
                "wialon_unit": self._state(i).unit if self.store.is_allowed(i) else "not_allowed",
                "last_gps_time": self._state(i).last_gps_time,
                "last_received_at": self._state(i).last_received_at,
                "last_sent_at": self._state(i).last_sent_at,
                "messages": counts.get(i, {}),
                "last_error": self._state(i).last_error,
            } for i in imeis],
        }


def _duration(seconds: float) -> str:
    seconds = int(seconds)
    d, rem = divmod(seconds, 86400)
    h, rem = divmod(rem, 3600)
    m = rem // 60
    parts = [f"{d}d"] * bool(d) + [f"{h}h"] * bool(h) + [f"{m}min"] * bool(m and not d)
    return " ".join(parts) or f"{seconds}s"

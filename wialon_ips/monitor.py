"""JSON API for the monitoring dashboard (the separate Next.js project in monitor-web/).

Every route needs the X-API-Key like the rest of the API; the dashboard calls it
server-side, so the key never reaches the browser.
"""
from __future__ import annotations

import asyncio
import time
from collections import Counter
from datetime import datetime, timezone
from typing import Callable

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from .accounts import need
from .users import actor
from . import history
from .bridge import AUTO_MODES, JimiBridge
from .geocode import Geocoder
from .remote_api import WialonRemoteAPI
from .store import EVENT_KINDS, EVENT_LEVELS, LINKED, NOT_LINKED

DAY = 86400
PREFIX = "/monitor/api"


class Label(BaseModel):
    label: str = Field("", max_length=80)


class Places(BaseModel):
    points: list[tuple[float, float]] = Field(..., max_length=300, description="[[lat, lon], …]")


class Imeis(BaseModel):
    imeis: list[str] = Field(..., min_length=1, max_length=500)


class AutoRule(BaseModel):
    mode: str = Field(..., description="off | prefixes | all")
    prefixes: list[str] = Field([], max_length=50, description="IMEI beginnings, 6-14 digits each")


class LinkCheck(BaseModel):
    imeis: list[str] | None = Field(None, description="Tags to test; omit for every allowed Tag")


def _valid_imei(imei: str) -> None:
    if not (imei.isdigit() and 5 <= len(imei) <= 20):
        raise HTTPException(422, "IMEI must be 5-20 digits")


def device_view(b: JimiBridge, imei: str, now: float, tag: dict, summary: dict,
                allowed: dict, position: dict | None) -> dict:
    """One Tag as the dashboard sees it: Jimi side, Wialon side, communication, queue."""
    st = b.devices.get(imei)
    is_allowed = imei in allowed
    last_rx = summary.get("last_received_at")
    if not last_rx:
        comm = "never"
    elif now - last_rx <= DAY:
        comm = "active"
    else:
        comm = "silent"
    link = tag.get("wialon_link") or "unknown"
    connection = st.unit if st and st.unit in ("ok", "network_error") else "idle"
    return {
        "imei": imei,
        "label": tag.get("label") or "",
        "name": tag.get("label") or tag.get("jimi_name") or f"Tag {imei[-6:]}",
        "allowed": is_allowed,
        "allowed_source": allowed.get(imei, {}).get("source"),
        "first_seen_at": tag.get("first_seen_at"),
        "jimi": {
            "name": tag.get("jimi_name"),
            "seen_at": tag.get("jimi_seen_at"),
            "online": None if tag.get("jimi_online") is None else bool(tag["jimi_online"]),
            "battery": tag.get("jimi_battery"),
            "expired": bool(tag.get("jimi_expired")),
        },
        "wialon": {
            "link": link if is_allowed else "not_allowed",
            "checked_at": tag.get("wialon_checked_at"),
            "linked_at": tag.get("wialon_linked_at"),
            "detail": tag.get("wialon_detail"),
            "connection": connection,
            "last_error": st.last_error if st else None,
        },
        "communication": {
            "state": comm,
            "last_received_at": last_rx,
            "last_sent_at": summary.get("last_sent_at"),
        },
        "counts": {
            "received_24h": summary.get("received_recent", 0) or 0,
            "sent_24h": summary.get("sent_recent", 0) or 0,
            "pending": summary.get("pending", 0) or 0,
            "sent": summary.get("sent", 0) or 0,
            "rejected": summary.get("rejected", 0) or 0,
            "expired": summary.get("expired", 0) or 0,
        },
        "position": position,
    }


def build_router(get_bridge: Callable[[], JimiBridge | None],
                 get_api: Callable[[], WialonRemoteAPI | None],
                 get_geocoder: Callable[[], Geocoder | None], info: dict) -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["monitoring"])
    units_cache: dict = {"at": 0.0, "data": None}

    def bridge() -> JimiBridge:
        b = get_bridge()
        if not b:
            raise HTTPException(503, "the Jimi bridge is disabled (JIMI_MODE=off)")
        return b

    def devices(b: JimiBridge) -> list[dict]:
        store, now = b.store, time.time()
        summary = store.device_summary(int(now - DAY))
        positions = store.last_positions()
        allowed = {a["imei"]: a for a in store.allowed()}
        tags = store.tags()
        imeis = sorted(set(tags) | set(allowed) | set(summary) | set(b.devices))
        views = [device_view(b, i, now, tags.get(i, {}), summary.get(i, {}), allowed, positions.get(i))
                 for i in imeis]
        add_addresses([v["position"] for v in views if v["position"]], queue=True)
        return views

    def add_addresses(points: list[dict], queue: bool) -> None:
        """Set point["address"]: {"short", "full"} when known, None while being looked up."""
        geo = get_geocoder()
        located = [p for p in points if p.get("lat") is not None and p.get("lon") is not None]
        if not geo or not located:
            return
        for p, a in zip(located, geo.lookup([(p["lat"], p["lon"]) for p in located], queue=queue)):
            p["address"] = a

    @router.get("/overview")
    async def overview():
        b = bridge()
        store, now = b.store, time.time()
        devs = devices(b)
        ours = [d for d in devs if d["allowed"]]
        events_24h = store.event_counts(now - DAY)
        count = lambda pred: sum(1 for d in ours if pred(d))
        return {
            "now": now,
            "started_at": b.started_at,
            "mode": b.mode,
            "polling_active": b.polling_active,
            "jimi_api": b.jimi is not None,
            "webhook_live_since": b.webhook_live_since,
            "webhook": b.webhook,
            "last_push_at": b.webhook["last_at"] or store.last_event_ts("webhook"),
            "last_poll_ok_at": b.last_poll_ok_at,
            "last_poll_error": b.last_poll_error,
            "last_reconcile_at": b.last_reconcile_at,
            "last_link_check_at": b.last_link_check_at,
            "reconcile_interval": b.cfg.reconcile_interval,
            "link_check_interval": b.cfg.link_check_interval,
            "keep_sent_days": b.cfg.keep_sent_days,
            "max_pending_days": b.cfg.max_pending_days,
            "event_days": b.cfg.event_days,
            "liveness_problem": b.liveness_problem(),
            "geocoder": ({"enabled": True, "pending": g.pending, "resolved": g.resolved, "last_error": g.last_error}
                         if (g := get_geocoder()) else {"enabled": False}),
            **info,
            "totals": {
                "tags": len(ours),
                "linked": count(lambda d: d["wialon"]["link"] == LINKED),
                "not_linked": count(lambda d: d["wialon"]["link"] == NOT_LINKED),
                "unknown": count(lambda d: d["wialon"]["link"] == "unknown"),
                "active": count(lambda d: d["communication"]["state"] == "active"),
                "silent": count(lambda d: d["communication"]["state"] != "active"),
                "in_jimi": count(lambda d: d["jimi"]["seen_at"] is not None),
                "received_24h": sum(d["counts"]["received_24h"] for d in devs),
                "sent_24h": sum(d["counts"]["sent_24h"] for d in devs),
                "pending": sum(d["counts"]["pending"] for d in ours),
                "blocked_pending": sum(d["counts"]["pending"] for d in ours
                                       if d["wialon"]["link"] == NOT_LINKED),
                "not_allowed": len(devs) - len(ours),
                "errors_24h": events_24h.get("error", 0),
                "warnings_24h": events_24h.get("warning", 0),
            },
            "devices": devs,
        }

    @router.get("/tags/{imei}")
    async def tag(imei: str):
        for d in devices(bridge()):
            if d["imei"] == imei:
                return d
        raise HTTPException(404, "unknown Tag")

    @router.get("/events")
    async def events(limit: int = Query(100, ge=1, le=500),
                     before_ts: float | None = None, before_id: int | None = None,
                     kind: list[str] = Query([]), level: list[str] = Query([]),
                     imei: str | None = None, q: str | None = Query(None, max_length=100)):
        if bad := set(kind) - set(EVENT_KINDS):
            raise HTTPException(422, f"unknown kind {sorted(bad)}")
        if bad := set(level) - set(EVENT_LEVELS):
            raise HTTPException(422, f"unknown level {sorted(bad)}")
        before = (before_ts, before_id) if before_ts is not None and before_id is not None else None
        rows = bridge().store.events(limit + 1, before, kind or None, level or None,
                                     imei or None, q or None)
        return {"events": rows[:limit], "has_more": len(rows) > limit}

    @router.get("/tags/{imei}/track")
    async def track(imei: str, hours: float = Query(24, gt=0, le=24 * 90)):
        since = int(time.time() - hours * 3600)
        return {"imei": imei, "points": bridge().store.track(imei, since)}

    @router.get("/tags/{imei}/history")
    async def tag_history(imei: str,
                          start: float | None = Query(None, description="Unix seconds; default 24 h before end"),
                          end: float | None = Query(None, description="Unix seconds; default now"),
                          types: list[str] = Query([], description="Position types to keep (GPS, WIFI, LBS…)"),
                          status: list[str] = Query([], description="pending | sent | rejected | expired"),
                          tz: int = Query(0, ge=-14 * 60, le=14 * 60, description="Viewer's UTC offset, minutes")):
        """Every stored position of a Tag in a period, filtered, with communication statistics."""
        _valid_imei(imei)
        end_t = int(end if end is not None else time.time())
        start_t = int(start if start is not None else end_t - DAY)
        if start_t >= end_t:
            raise HTTPException(422, "start must be before end")
        if end_t - start_t > 92 * DAY:
            raise HTTPException(422, "at most 92 days at a time")
        rows = await asyncio.to_thread(bridge().store.history_rows, imei, start_t, end_t)
        every = [history.point(r) for r in rows]
        available = dict(Counter(p["pos_type"] or "unknown" for p in every))
        wanted_types, wanted_status = set(types), set(status)
        points = [p for p in every
                  if (not wanted_types or (p["pos_type"] or "unknown") in wanted_types)
                  and (not wanted_status or p["status"] in wanted_status)]
        shown = history.thin(points)
        add_addresses(shown, queue=False)          # cached ones only; the dashboard asks for what it shows
        return {"imei": imei, "start": start_t, "end": end_t, "total": len(points),
                "truncated": len(shown) < len(points), "available_types": available,
                "stats": history.stats(points, start_t, end_t, tz), "points": shown}

    @router.get("/report")
    async def report(start: float | None = Query(None, description="Unix seconds; default 24 h before end"),
                     end: float | None = Query(None, description="Unix seconds; default now")):
        """Every known Tag with what Jimi pushed and what Wialon accepted over a period
        (for the printable reports of the dashboard)."""
        b = bridge()
        end_t = int(end if end is not None else time.time())
        start_t = int(start if start is not None else end_t - DAY)
        if start_t >= end_t:
            raise HTTPException(422, "start must be before end")
        per = await asyncio.to_thread(b.store.period_report, start_t, end_t)
        views = {d["imei"]: d for d in devices(b)}
        rows = []
        for imei in sorted(set(per) | set(views)):
            v, p = views.get(imei), per.get(imei, {})
            rows.append({
                "imei": imei, "name": v["name"] if v else f"Tag {imei[-6:]}", "label": v["label"] if v else "",
                "allowed": bool(v and v["allowed"]), "wialon_link": v["wialon"]["link"] if v else "unknown",
                "received": p.get("received", 0), "first_received_at": p.get("first_received_at"),
                "last_received_at": p.get("last_received_at"),
                "delivered": p.get("delivered", 0), "first_delivered_at": p.get("first_delivered_at"),
                "last_delivered_at": p.get("last_delivered_at"),
                "refused": p.get("refused", 0), "pending_now": p.get("pending_now", 0),
                "position": v["position"] if v else None,
            })
        return {"start": start_t, "end": end_t, "generated_at": time.time(), "tags": rows}

    @router.get("/allowlist")
    async def allowlist():
        """The automatic approval rule, the Tags waiting for approval and those marked "not ours"."""
        b = bridge()
        rule = b.auto_allow_rule()
        tags = b.store.tags()
        waiting = b.store.waiting_approval()
        for w in waiting:
            w["matches_rule"] = b.rule_matches(w["imei"], {**rule, "mode": "prefixes"}) is not None
            w["jimi_name"] = (tags.get(w["imei"]) or {}).get("jimi_name")
        return {"rule": rule, "suggested_prefixes": b.suggest_prefixes(a["imei"] for a in b.store.allowed()),
                "waiting": waiting, "ignored": b.store.ignored()}

    @router.put("/allowlist/rule", dependencies=[need("admin")])
    async def set_rule(body: AutoRule):
        if body.mode not in AUTO_MODES:
            raise HTTPException(422, f"mode must be one of {', '.join(AUTO_MODES)}")
        for p in body.prefixes:
            if not (p.strip().isdigit() and 6 <= len(p.strip()) <= 14):
                raise HTTPException(422, f"{p!r}: an IMEI range is 6 to 14 digits")
        if body.mode == "prefixes" and not body.prefixes:
            raise HTTPException(422, "give at least one IMEI range")
        added = bridge().set_auto_allow(body.mode, body.prefixes)
        return {"rule": bridge().auto_allow_rule(), "approved": added}

    @router.post("/allowlist/approve", dependencies=[need("operator")])
    async def approve(body: Imeis):
        for i in body.imeis:
            _valid_imei(i)
        return {"approved": bridge().approve(body.imeis)}

    @router.post("/allowlist/ignore", dependencies=[need("operator")])
    async def ignore(body: Imeis):
        for i in body.imeis:
            _valid_imei(i)
        by = (actor.get() or {}).get("username")
        return {"ignored": bridge().ignore(body.imeis, by)}

    @router.delete("/allowlist/ignore/{imei}", dependencies=[need("operator")])
    async def unignore(imei: str):
        _valid_imei(imei)
        return {"restored": bridge().unignore(imei)}

    @router.post("/places")
    async def places(body: Places):
        """Street addresses of positions, in the same order: {"short", "full"} when known,
        null while being looked up (ask again in a few seconds)."""
        geo = get_geocoder()
        if not geo:
            return {"enabled": False, "addresses": [None] * len(body.points), "pending": 0}
        for lat, lon in body.points:
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise HTTPException(422, "latitude or longitude out of range")
        return {"enabled": True, "addresses": geo.lookup(body.points), "pending": geo.pending}

    @router.get("/throughput")
    async def throughput(hours: int = Query(24, ge=1, le=24 * 30)):
        bucket = 3600 if hours <= 48 else 3 * 3600 if hours <= 24 * 7 else 12 * 3600
        since = int(time.time() - hours * 3600)
        return {"bucket": bucket, "series": bridge().store.throughput(since, bucket)}

    @router.put("/tags/{imei}/label", dependencies=[need("operator")])
    async def set_label(imei: str, body: Label):
        _valid_imei(imei)
        bridge().set_label(imei, body.label.strip())
        return {"imei": imei, "label": body.label.strip()}

    @router.post("/wialon/check", dependencies=[need("operator")])
    async def check_links(body: LinkCheck | None = None):
        """Test the Wialon login of allowed Tags now (no data is sent)."""
        imeis = body.imeis if body else None
        for i in imeis or []:
            _valid_imei(i)
        return {"results": await bridge().check_wialon_links(imeis)}

    @router.post("/reconcile", dependencies=[need("operator")])
    async def reconcile(since: datetime | None = Query(
            None, description="Re-read every Tag's Jimi history from this time (max 30 days back)")):
        """Compare with the Jimi API now and fetch points the webhook missed."""
        b = bridge()
        if b.jimi is None:
            raise HTTPException(409, "no Jimi API credentials (JIMI_APP_KEY / JIMI_ACCOUNT)")
        if since is not None and since.tzinfo is None:
            since = since.replace(tzinfo=timezone.utc)
        if b.polling_active and since is None:
            b.trigger_poll()
        else:
            b.trigger_reconcile(since)
        if since is not None:
            b.event("admin", "info", f"Recovery from the Jimi API requested since {since:%Y-%m-%d %H:%M} UTC")
        return {"status": "started", "since": since}

    @router.get("/wialon/units")
    async def wialon_units():
        """Units visible to WIALON_TOKEN, with their last message (cached for 60 s)."""
        api = get_api()
        if not api:
            return {"units": [], "error": "WIALON_TOKEN is not configured"}
        if units_cache["data"] is None or time.time() - units_cache["at"] > 60:
            try:
                raw = await api.units()
            except Exception as e:   # a Wialon outage must not break the dashboard
                return {"units": [], "error": str(e)}
            units_cache["data"] = [{
                "id": u.get("id"), "name": u.get("nm"),
                "last_message_at": (u.get("lmsg") or {}).get("t"),
                "lat": (u.get("pos") or {}).get("y"), "lon": (u.get("pos") or {}).get("x"),
            } for u in raw]
            units_cache["at"] = time.time()
        return {"units": units_cache["data"], "fetched_at": units_cache["at"]}

    return router

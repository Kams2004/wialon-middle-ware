"""Monitoring page: a single-page dashboard at /monitor and its JSON API.

The page itself (HTML/JS/CSS) is public and holds no data; every /monitor/api call
needs the X-API-Key like the rest of the API (the page asks for the key once).
"""
from __future__ import annotations

import time
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .bridge import JimiBridge
from .remote_api import WialonRemoteAPI
from .store import EVENT_KINDS, EVENT_LEVELS

STATIC_DIR = Path(__file__).parent / "monitor_static"
DAY = 86400


class Label(BaseModel):
    label: str = Field("", max_length=80)


def _unit_state(bridge: JimiBridge, imei: str, allowed: bool, last_wialon: str | None) -> str:
    """ok | not_in_wialon | network_error | waiting | not_allowed"""
    if not allowed:
        return "not_allowed"
    st = bridge.devices.get(imei)
    if st and st.unit != "unknown":
        return st.unit
    # after a restart the in-memory state is empty: fall back to the journal
    if last_wialon:
        if last_wialon.startswith(("Delivered", "Wialon accepts")):
            return "ok"
        if "refused the login" in last_wialon:
            return "not_in_wialon"
        if "unreachable" in last_wialon:
            return "network_error"
    return "waiting"


def build_router(get_bridge: Callable[[], JimiBridge | None],
                 get_api: Callable[[], WialonRemoteAPI | None], info: dict) -> APIRouter:
    router = APIRouter()
    units_cache: dict = {"at": 0.0, "data": None}

    def bridge() -> JimiBridge:
        b = get_bridge()
        if not b:
            raise HTTPException(503, "the Jimi bridge is disabled (JIMI_MODE=off)")
        return b

    @router.get("/monitor", include_in_schema=False)
    @router.get("/monitor/", include_in_schema=False)
    async def page():
        return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    @router.get("/monitor/api/overview")
    async def overview():
        b = bridge()
        store, now = b.store, time.time()
        summary = store.device_summary(int(now - DAY))
        positions = store.last_positions()
        allowed = {a["imei"]: a for a in store.allowed()}
        labels = b.labels()
        last_wialon = store.last_wialon_outcome()
        devices = []
        for imei in sorted(set(allowed) | set(summary) | set(b.devices)):
            st = b.devices.get(imei)
            s = summary.get(imei, {})
            devices.append({
                "imei": imei,
                "label": labels.get(imei, ""),
                "name": st.name if st else "",
                "allowed": imei in allowed,
                "allowed_source": allowed.get(imei, {}).get("source"),
                "unit": _unit_state(b, imei, imei in allowed, last_wialon.get(imei)),
                "last_error": st.last_error if st else None,
                "last_received_at": s.get("last_received_at"),
                "last_sent_at": s.get("last_sent_at"),
                "received_24h": s.get("received_recent", 0),
                "sent_24h": s.get("sent_recent", 0),
                "pending": s.get("pending", 0),
                "sent": s.get("sent", 0),
                "rejected": s.get("rejected", 0),
                "expired": s.get("expired", 0),
                "position": positions.get(imei),
            })
        ours = [d for d in devices if d["allowed"]]
        events_24h = store.event_counts(now - DAY)
        return {
            "now": now,
            "started_at": b.started_at,
            "mode": b.mode,
            "polling_active": b.polling_active,
            "webhook_live_since": b.webhook_live_since,
            "webhook": b.webhook,
            # survives restarts, unlike webhook["last_at"]
            "last_push_at": b.webhook["last_at"] or store.last_event_ts("webhook"),
            "last_poll_at": b.last_poll_at,
            "last_poll_ok_at": b.last_poll_ok_at,
            "last_poll_error": b.last_poll_error,
            "keep_sent_days": b.cfg.keep_sent_days,
            "max_pending_days": b.cfg.max_pending_days,
            "event_days": b.cfg.event_days,
            **info,
            "totals": {
                "tags": len(ours),
                "communicating_24h": sum(1 for d in ours if d["received_24h"]),
                "delivering": sum(1 for d in ours if d["unit"] == "ok"),
                "no_unit": sum(1 for d in ours if d["unit"] == "not_in_wialon"),
                "received_24h": sum(d["received_24h"] for d in devices),
                "sent_24h": sum(d["sent_24h"] for d in devices),
                "pending": sum(d["pending"] for d in ours),
                "not_allowed_pending": sum(d["pending"] for d in devices if not d["allowed"]),
                "errors_24h": events_24h.get("error", 0),
                "warnings_24h": events_24h.get("warning", 0),
            },
            "devices": devices,
        }

    @router.get("/monitor/api/events")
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

    @router.get("/monitor/api/tags/{imei}/track")
    async def track(imei: str, hours: float = Query(24, gt=0, le=24 * 90)):
        since = int(time.time() - hours * 3600)
        return {"imei": imei, "points": bridge().store.track(imei, since)}

    @router.get("/monitor/api/throughput")
    async def throughput(hours: int = Query(24, ge=1, le=24 * 30)):
        bucket = 3600 if hours <= 48 else 3 * 3600 if hours <= 24 * 7 else 12 * 3600
        since = int(time.time() - hours * 3600)
        return {"bucket": bucket, "series": bridge().store.throughput(since, bucket)}

    @router.put("/monitor/api/tags/{imei}/label")
    async def set_label(imei: str, body: Label):
        if not (imei.isdigit() and 5 <= len(imei) <= 20):
            raise HTTPException(422, "IMEI must be 5-20 digits")
        bridge().set_label(imei, body.label.strip())
        return {"imei": imei, "label": body.label.strip()}

    @router.get("/monitor/api/wialon/units")
    async def wialon_units():
        """Units visible to WIALON_TOKEN, with their last message (cached for 60 s)."""
        api = get_api()
        if not api:
            return {"units": [], "error": "WIALON_TOKEN is not configured"}
        if units_cache["data"] is None or time.time() - units_cache["at"] > 60:
            try:
                raw = await api.units()
            except Exception as e:   # a Wialon outage must not break the page
                return {"units": [], "error": str(e)}
            units_cache["data"] = [{
                "id": u.get("id"), "name": u.get("nm"),
                "last_message_at": (u.get("lmsg") or {}).get("t"),
                "lat": (u.get("pos") or {}).get("y"), "lon": (u.get("pos") or {}).get("x"),
            } for u in raw]
            units_cache["at"] = time.time()
        return {"units": units_cache["data"], "fetched_at": units_cache["at"]}

    return router

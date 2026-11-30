"""Street addresses for positions (reverse geocoding), cached in the bridge's database.

Uses OpenStreetMap's Nominatim by default, within its usage policy: at most one request
per second, an identifying User-Agent, every answer cached for good. Positions are
grouped on a ~11 m grid (4 decimals), so a Tag that stays put costs a single lookup.

Nothing is looked up on its own: the dashboard asks for the positions it shows, and the
answer comes from the cache; what is missing is queued and resolved in the background.
"""
from __future__ import annotations

import asyncio
import logging
import sqlite3
import time
from typing import Callable

import httpx

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS places (
    key        TEXT PRIMARY KEY,      -- "lat,lon" rounded to 4 decimals
    short      TEXT,                  -- "Rue Joss, Bonanjo, Douala"; NULL: no address there
    full       TEXT,
    ok         INTEGER NOT NULL,      -- 0: the lookup failed, retried after RETRY_AFTER
    fetched_at INTEGER NOT NULL
);
"""
RETRY_AFTER = 6 * 3600
MAX_QUEUE = 2000
USER_AGENT = "TagBridge/1.0 (Jimi-to-Wialon bridge monitor; self-hosted)"

ROAD = ("road", "pedestrian", "footway", "path", "residential", "square", "track", "cycleway")
AREA = ("neighbourhood", "quarter", "suburb", "city_district", "hamlet", "village")
CITY = ("city", "town", "municipality", "county", "state")


def key(lat: float, lon: float) -> str:
    return f"{lat:.4f},{lon:.4f}"


def short_address(data: dict) -> str | None:
    """A short, readable address from a Nominatim answer: "[place · ]road, area, city"."""
    a = data.get("address") or {}
    road = next((a[k] for k in ROAD if a.get(k)), None)
    if road and a.get("house_number"):
        road = f"{a['house_number']} {road}"
    area = next((a[k] for k in AREA if a.get(k)), None)
    city = next((a[k] for k in CITY if a.get(k)), None)
    parts: list[str] = []
    for p in (road, area, city):
        if p and p not in parts:
            parts.append(p)
    name = data.get("name")
    if name and name not in parts and data.get("addresstype") not in ("road", "city", "suburb", "neighbourhood"):
        return f"{name} · {', '.join(parts)}" if parts else name
    if parts:
        return ", ".join(parts)
    return (data.get("display_name") or "").split(",")[0].strip() or None


class Geocoder:
    def __init__(self, db: sqlite3.Connection, url: str = "https://nominatim.openstreetmap.org/reverse",
                 language: str = "fr,en", email: str = "", interval: float = 1.1,
                 transport: httpx.AsyncBaseTransport | None = None,
                 journal: Callable[..., None] | None = None):
        self.db = db
        self.db.executescript(SCHEMA)
        self.url, self.language, self.email, self.interval = url, language, email, interval
        self.journal = journal or (lambda *a, **k: None)
        self._http = httpx.AsyncClient(timeout=httpx.Timeout(20, connect=15), transport=transport,
                                       headers={"User-Agent": USER_AGENT})
        self._queue: asyncio.Queue[tuple[float, float]] = asyncio.Queue(MAX_QUEUE)
        self._queued: set[str] = set()
        self._task: asyncio.Task | None = None
        self.resolved = 0
        self.last_error: str | None = None

    # ---------- cache ----------

    def cached(self, keys) -> dict[str, dict]:
        keys = list(dict.fromkeys(keys))
        out: dict[str, dict] = {}
        for i in range(0, len(keys), 500):
            chunk = keys[i:i + 500]
            rows = self.db.execute(
                f"SELECT key, short, full, ok, fetched_at FROM places WHERE key IN ({','.join('?' * len(chunk))})",
                chunk).fetchall()
            for k, short, full, ok, at in rows:
                out[k] = {"short": short, "full": full, "ok": bool(ok), "at": at}
        return out

    def _save(self, k: str, short: str | None, full: str | None, ok: bool) -> None:
        self.db.execute("INSERT OR REPLACE INTO places(key, short, full, ok, fetched_at) VALUES (?, ?, ?, ?, ?)",
                        (k, short, full, int(ok), int(time.time())))

    def lookup(self, points: list[tuple[float, float]], queue: bool = True) -> list[dict | None]:
        """Addresses of these positions, in the same order: {"short", "full"} when known
        (short is None when there is no address there), None while not looked up yet
        (it is queued then)."""
        keys = [key(lat, lon) for lat, lon in points]
        hits = self.cached(keys)
        now = time.time()
        out: list[dict | None] = []
        for (lat, lon), k in zip(points, keys):
            h = hits.get(k)
            if h and (h["ok"] or now - h["at"] < RETRY_AFTER):
                out.append({"short": h["short"], "full": h["full"]} if h["ok"] else {"short": None, "full": None})
                continue
            out.append(None)
            if queue:
                self.enqueue(lat, lon)
        return out

    def enqueue(self, lat: float, lon: float) -> None:
        k = key(lat, lon)
        if k in self._queued:
            return
        try:
            self._queue.put_nowait((lat, lon))
            self._queued.add(k)
        except asyncio.QueueFull:
            pass

    @property
    def pending(self) -> int:
        return self._queue.qsize()

    # ---------- background resolver ----------

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="geocoder")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        await self._http.aclose()

    async def resolve(self, lat: float, lon: float) -> float:
        """Look one position up and cache it; returns how long to wait before the next request."""
        k = key(lat, lon)
        hit = self.cached([k]).get(k)
        if hit and (hit["ok"] or time.time() - hit["at"] < RETRY_AFTER):
            return 0                                   # resolved meanwhile (same grid cell)
        params = {"format": "jsonv2", "lat": f"{lat:.6f}", "lon": f"{lon:.6f}", "zoom": 18,
                  "addressdetails": 1, "accept-language": self.language}
        if self.email:
            params["email"] = self.email
        try:
            r = await self._http.get(self.url, params=params)
        except httpx.HTTPError as e:
            self.last_error = f"address service unreachable ({type(e).__name__}{f': {e}' if str(e) else ''})"
            self.enqueue(lat, lon)                     # try again after the pause
            return 30
        if r.status_code in (403, 429):
            self.last_error = f"address lookup refused (HTTP {r.status_code})"
            self.journal("system", "warning", f"The address service refused a lookup (HTTP {r.status_code}); "
                         "pausing address lookups for 10 minutes", coalesce=3600)
            self.enqueue(lat, lon)
            return 600
        if r.status_code != 200:
            self.last_error = f"address lookup failed (HTTP {r.status_code})"
            self._save(k, None, None, ok=False)
            return self.interval
        data = r.json()
        if "error" in data:                            # e.g. the middle of the sea
            self._save(k, None, None, ok=True)
        else:
            self._save(k, short_address(data), data.get("display_name"), ok=True)
        self.resolved += 1
        self.last_error = None
        return self.interval

    async def _run(self) -> None:
        while True:
            lat, lon = await self._queue.get()
            self._queued.discard(key(lat, lon))
            try:
                wait = await self.resolve(lat, lon)
            except Exception:                          # never let one bad answer stop the resolver
                log.exception("address lookup of %s,%s failed", lat, lon)
                wait = 5
            if wait:
                await asyncio.sleep(wait)

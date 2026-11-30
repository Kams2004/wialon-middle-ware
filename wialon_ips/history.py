"""Position history of one Tag: the points of a period, filtered, and how the Tag communicated.

Used by the dashboard's Tag page: the route on the map, the list of positions and the
"Communication" figures (how often the Tag reports, its longest silences, delays).
"""
from __future__ import annotations

import json
import math
import statistics
from collections import Counter

MAX_POINTS = 20_000
# interval distribution buckets: (upper bound in seconds, label)
BUCKETS = [(60, "< 1 min"), (300, "1–5 min"), (900, "5–15 min"), (3600, "15–60 min"),
           (6 * 3600, "1–6 h"), (math.inf, "> 6 h")]


def point(row) -> dict:
    """A stored message as the dashboard shows it."""
    msg_id, gps_time, payload, status, created_at, sent_at = row
    d = json.loads(payload)
    p = d.get("params") or {}
    return {"id": msg_id, "t": gps_time, "lat": d.get("lat"), "lon": d.get("lon"),
            "speed": d.get("speed"), "course": d.get("course"), "status": status,
            "pos_type": p.get("pos_type"), "confidence": p.get("confidence"), "battery": p.get("battery"),
            "rx": created_at, "sent_at": sent_at}


def haversine_m(a: dict, b: dict) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a["lat"], a["lon"], b["lat"], b["lon"]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(min(1.0, math.sqrt(h)))


def _summary(values: list[float]) -> dict | None:
    if not values:
        return None
    s = sorted(values)
    return {"avg": round(statistics.fmean(s), 1), "median": round(statistics.median(s), 1),
            "p90": round(s[min(len(s) - 1, int(len(s) * 0.9))], 1), "max": round(s[-1], 1), "n": len(s)}


def stats(points: list[dict], start: int, end: int, tz_minutes: int = 0) -> dict:
    """How the Tag communicated over the selected points (oldest first)."""
    offset = tz_minutes * 60
    times = [p["t"] for p in points]
    intervals = [(b - a, a, b) for a, b in zip(times, times[1:]) if b > a]
    gaps = sorted(intervals, reverse=True)[:5]
    buckets = Counter()
    for sec, _, _ in intervals:
        buckets[next(label for bound, label in BUCKETS if sec < bound)] += 1

    by_hour = [0] * 24
    by_day: Counter = Counter()
    for t in times:
        local = t + offset
        by_hour[(local // 3600) % 24] += 1
        by_day[local // 86400] += 1
    first_day, last_day = (start + offset) // 86400, (end + offset) // 86400

    located = [p for p in points if p["lat"] is not None and p["lon"] is not None]
    distance = sum(haversine_m(a, b) for a, b in zip(located, located[1:]))
    jimi = [p["rx"] - p["t"] for p in points if p["rx"] is not None and p["rx"] >= p["t"] - 60]
    wialon = [p["sent_at"] - p["rx"] for p in points if p["sent_at"] and p["rx"] and p["sent_at"] >= p["rx"]]
    silent_now = end - times[-1] if times else end - start

    return {
        "count": len(points),
        "first_t": times[0] if times else None,
        "last_t": times[-1] if times else None,
        "interval": _summary([i[0] for i in intervals]),
        "longest_gaps": [{"seconds": s, "from": a, "to": b} for s, a, b in gaps],
        "silent_at_end": silent_now,
        "distribution": [{"label": label, "count": buckets.get(label, 0)} for _, label in BUCKETS],
        "by_hour": by_hour,
        "by_day": [{"day": d * 86400 - offset, "count": by_day.get(d, 0)} for d in range(first_day, last_day + 1)],
        "distance_m": round(distance),
        "jimi_delay": _summary(jimi),
        "wialon_delay": _summary(wialon),
        "types": dict(Counter(p["pos_type"] or "unknown" for p in points)),
        "statuses": dict(Counter(p["status"] for p in points)),
    }


def thin(points: list[dict], limit: int = MAX_POINTS) -> list[dict]:
    """Keep at most `limit` points, evenly spread, always with the first and the last."""
    if len(points) <= limit:
        return points
    step = len(points) / limit
    return [points[int(i * step)] for i in range(limit - 1)] + [points[-1]]

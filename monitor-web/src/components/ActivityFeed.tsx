"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useOverview } from "./OverviewProvider";
import { bridge } from "@/lib/api";
import { ago, dayLabel, fmtDateTime, fmtN, fmtTime, toMs } from "@/lib/format";
import { KIND_LABEL } from "@/lib/status";
import type { BridgeEvent, Device, EventKind } from "@/lib/types";

const KIND_ICON: Record<EventKind, string> = { webhook: "inbox", poll: "poll", wialon: "send", system: "power", admin: "tag", access: "key" };
const LABELS: Record<string, string> = {
  from: "Sender", tags: "Points per Tag", errors: "Problems", first: "Oldest point", last: "Newest point",
  answer: "Wialon answer", pending: "Points waiting", body: "Body", content_type: "Content type",
  down_since: "Down since", seconds: "Seconds", source: "Source", gps_time: "Point time", error: "Error",
  not_linked: "Not in Wialon",
};

function DataRows({ data, names }: { data: Record<string, unknown>; names: Map<string, string> }) {
  const rows = Object.entries(data).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length) &&
    !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length));
  const show = (k: string, v: unknown): string => {
    if (k === "tags" && v && typeof v === "object") {
      return Object.entries(v as Record<string, number>).map(([i, n]) => `${names.get(i) ?? `Tag ${i.slice(-6)}`} (${i}): ${n}`).join("\n");
    }
    if (k === "not_linked" && Array.isArray(v)) return v.map((i) => `${names.get(i) ?? i} (${i})`).join("\n");
    if (typeof v === "object") return JSON.stringify(v, null, 1);
    if (/^\d{4}-\d\d-\d\dT/.test(String(v))) return `${fmtDateTime(String(v))}  (${v})`;
    return String(v);
  };
  if (!rows.length) return null;
  return <dl className="ev-data">{rows.map(([k, v]) => <div key={k} className="ev-data-row"><dt>{LABELS[k] ?? k}</dt><dd>{show(k, v)}</dd></div>)}</dl>;
}

function EventRow({ ev, names, compact, fresh }: { ev: BridgeEvent; names: Map<string, string>; compact?: boolean; fresh?: boolean }) {
  const [open, setOpen] = useState(false);
  const hasData = !!ev.data && Object.values(ev.data).some((v) => v != null && !(Array.isArray(v) && !v.length));
  return (
    <li className={`ev k-${ev.kind} l-${ev.level}${fresh ? " fresh" : ""}`}>
      <div className="ev-icon" aria-hidden="true"><Icon name={ev.level === "info" ? KIND_ICON[ev.kind] ?? "power" : "alert"} /></div>
      <div className="ev-body">
        <div className="ev-msg">{ev.message}</div>
        <div className="ev-meta">
          <span>{KIND_LABEL[ev.kind] ?? ev.kind}</span>
          {ev.level !== "info" && <span className={`lvl ${ev.level}`}>{ev.level === "error" ? "Error" : "Warning"}</span>}
          {ev.imei && !compact && <Link className="ev-tag" href={`/tags/${ev.imei}`}>{names.get(ev.imei) ?? ev.imei}</Link>}
          {ev.repeats > 1 && <span className="ev-rep" title={`First at ${fmtDateTime(ev.ts)}`}>×{fmtN(ev.repeats)} since {fmtTime(ev.ts)}</span>}
          {hasData && <button className="ev-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide details" : "Details"}</button>}
        </div>
        {open && ev.data && <DataRows data={ev.data} names={names} />}
      </div>
      <div className="ev-time" title={new Date((toMs(ev.last_ts) ?? 0)).toLocaleString()}>{fmtTime(ev.last_ts)}<small>{ago(ev.last_ts)}</small></div>
    </li>
  );
}

const KINDS: Array<[EventKind | "", string]> = [["", "All"], ["webhook", "Jimi pushes"], ["poll", "Jimi API"], ["wialon", "Wialon"], ["system", "System"], ["admin", "Changes"], ["access", "Sign-ins & accounts"]];

export function ActivityFeed({ imei, compact, limit = 60, filters = true, devices, maxHeight }:
  { imei?: string; compact?: boolean; limit?: number; filters?: boolean; devices: Device[]; maxHeight?: number }) {
  const { tick } = useOverview();
  const [events, setEvents] = useState<BridgeEvent[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const [kind, setKind] = useState<EventKind | "">("");
  const [levels, setLevels] = useState("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);
  const known = useRef(new Map<number, number>());
  const names = new Map(devices.map((d) => [d.imei, d.name]));

  const params = useCallback((extra: Record<string, string | number> = {}) => {
    const p = new URLSearchParams();
    if (kind) p.append("kind", kind);
    if (levels) levels.split(",").forEach((l) => p.append("level", l));
    if (query) p.set("q", query);
    if (imei) p.set("imei", imei);
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return p.toString();
  }, [kind, levels, query, imei]);

  // first page: replaced when the filters change, merged on every overview refresh
  // (so new or repeated events float to the top while older pages stay loaded)
  const filterKey = useRef<string | null>(null);
  useEffect(() => {
    let off = false;
    const key = params();
    const reset = filterKey.current !== key;
    filterKey.current = key;
    bridge<{ events: BridgeEvent[]; has_more: boolean }>(`monitor/api/events?${params({ limit })}`).then((r) => {
      if (off) return;
      if (reset) {
        setEvents(r.events);
        setHasMore(r.has_more);
        setFresh(new Set());
      } else {
        setFresh(new Set(r.events.filter((e) => known.current.get(e.id) !== e.last_ts).map((e) => e.id)));
        setEvents((old) => {
          const ids = new Set(r.events.map((e) => e.id));
          const oldest = r.events.length ? r.events[r.events.length - 1].last_ts : Infinity;
          const rest = old.filter((e) => !ids.has(e.id) && e.last_ts < oldest);
          if (!rest.length) setHasMore(r.has_more);
          return [...r.events, ...rest];
        });
      }
      r.events.forEach((e) => known.current.set(e.id, e.last_ts));
      setLoaded(true);
    }).catch(() => {});
    return () => { off = true; };
  }, [params, tick, limit]);

  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(t); }, [q]);

  const older = async () => {
    const last = events[events.length - 1];
    if (!last) return;
    const r = await bridge<{ events: BridgeEvent[]; has_more: boolean }>(
      `monitor/api/events?${params({ limit: 100, before_ts: last.last_ts, before_id: last.id })}`);
    setEvents((old) => [...old, ...r.events]);
    setHasMore(r.has_more);
  };

  const rows: React.ReactNode[] = [];
  let day = "";
  for (const ev of events) {
    const d = dayLabel(toMs(ev.last_ts) ?? 0);
    if (d !== day && !compact) { rows.push(<li key={`d-${d}-${ev.id}`} className="ev-day">{d}</li>); day = d; }
    rows.push(<EventRow key={ev.id} ev={ev} names={names} compact={compact} fresh={fresh.has(ev.id)} />);
  }

  return (
    <div className="activity">
      {filters && (
        <div className="toolbar wrap">
          <div className="chips" role="group" aria-label="Event type">
            {KINDS.map(([k, l]) => <button key={k} className={`chip${kind === k ? " on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}
          </div>
          <select aria-label="Severity" value={levels} onChange={(e) => setLevels(e.target.value)}>
            <option value="">All severities</option>
            <option value="warning,error">Warnings &amp; errors</option>
            <option value="error">Errors only</option>
          </select>
          <input className="search" type="search" placeholder="Search activity" aria-label="Search activity" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <ol className={`timeline${compact ? " compact" : ""}`} style={maxHeight ? { maxHeight, overflow: "auto" } : undefined}>
        {rows}
        {loaded && !events.length && <li className="empty">No activity matches.</li>}
        {!loaded && <li className="empty">Loading…</li>}
      </ol>
      <div className="timeline-foot">
        {hasMore ? <button className="btn btn-ghost" onClick={older}>Load older activity</button>
          : events.length > 0 && <span className="muted small">Start of the journal</span>}
      </div>
    </div>
  );
}

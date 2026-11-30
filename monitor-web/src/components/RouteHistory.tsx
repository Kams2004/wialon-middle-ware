"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useOverview } from "./OverviewProvider";
import type { PathMode } from "./TagMap";
import { Card, LinkPill, Seg } from "./ui";
import { bridge } from "@/lib/api";
import { fmtFull, fmtN, span, toLocalInput } from "@/lib/format";
import { addressOf, requestAddresses, seedAddresses, useAddresses } from "@/lib/places";
import { POINT } from "@/lib/status";
import type { Device, History, HistoryPoint, Position } from "@/lib/types";

const TagMap = dynamic(() => import("./TagMap"), { ssr: false, loading: () => <div className="map map-loading" /> });

type Preset = "6h" | "24h" | "7d" | "30d" | "custom";
const PRESET_S: Record<Exclude<Preset, "custom">, number> = { "6h": 6 * 3600, "24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400 };
const STATUSES = ["sent", "pending", "rejected", "expired"] as const;
const ROW = 58;           // px, one row of the positions list
const SPEEDS = [1, 4, 16] as const;

export interface Period { start: number; end: number }

/** The Tag's route over a period: filters, map, list of positions, replay. */
export function RouteHistory({ device, onHistory, selectRef, others, onPickTag, onClose }: {
  device: Device;
  onHistory?: (h: History | null) => void;
  selectRef?: React.MutableRefObject<((t: number) => void) | null>;
  others?: Device[];                     // overview: keep every Tag on the map
  onPickTag?: (imei: string) => void;    // overview: a click on another Tag switches to it
  onClose?: () => void;                  // overview: back to the live map
}) {
  const { tick } = useOverview();
  const [preset, setPreset] = useState<Preset>("24h");
  const [from, setFrom] = useState(() => toLocalInput(Date.now() - 86400_000));
  const [to, setTo] = useState(() => toLocalInput(Date.now()));
  const [types, setTypes] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(4);
  const [newestFirst, setNewestFirst] = useState(false);
  const [showPoints, setShowPoints] = useState(true);
  const [pathMode, setPathMode] = useState<PathMode>("full");
  const [fly, setFly] = useState(false);       // zoom onto the selected point (a click), or only keep it in view
  const selectedId = useRef<number | null>(null);

  const period = useCallback((): Period => {
    if (preset !== "custom") {
      const end = Math.floor(Date.now() / 1000);
      return { start: end - PRESET_S[preset], end };
    }
    return { start: Math.floor(new Date(from).getTime() / 1000), end: Math.floor(new Date(to).getTime() / 1000) };
  }, [preset, from, to]);

  // load; presets follow the live refresh, a custom period is loaded once
  const liveTick = preset === "custom" ? 0 : tick;
  useEffect(() => {
    const { start, end } = period();
    if (!(start < end)) { setError("The start must be before the end."); return; }
    const q = new URLSearchParams({ start: String(start), end: String(end), tz: String(-new Date().getTimezoneOffset()) });
    types.forEach((t) => q.append("types", t));
    statuses.forEach((s) => q.append("status", s));
    let off = false;
    setLoading(true);
    bridge<History>(`monitor/api/tags/${device.imei}/history?${q}`).then((h) => {
      if (off) return;
      seedAddresses(h.points);
      setData(h); setError(""); onHistory?.(h);
      // keep the same point selected across refreshes
      const i = selectedId.current == null ? -1 : h.points.findIndex((p) => p.id === selectedId.current);
      setSelected(i >= 0 ? i : null);
    }).catch((e) => { if (!off) setError((e as Error).message); }).finally(() => { if (!off) setLoading(false); });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.imei, period, types, statuses, liveTick]);

  const points = useMemo(() => data?.points ?? [], [data]);
  const select = useCallback((i: number | null, zoom = false) => {
    setFly(zoom);
    setSelected(i);
    selectedId.current = i == null ? null : points[i]?.id ?? null;
  }, [points]);

  // other parts of the page (the longest silences) can select a point by time
  useEffect(() => {
    if (!selectRef) return;
    selectRef.current = (t: number) => {
      const i = points.findIndex((p) => p.t >= t);
      if (i >= 0) { setPlaying(false); select(i, true); document.getElementById("route")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    };
  }, [points, select, selectRef]);

  // replay
  useEffect(() => {
    if (!playing) return;
    setFly(false);
    const id = setInterval(() => setSelected((cur) => (cur == null || cur >= points.length - 1 ? 0 : cur + 1)), 900 / speed);
    return () => clearInterval(id);
  }, [playing, speed, points]);
  useEffect(() => {
    selectedId.current = selected == null ? null : points[selected]?.id ?? null;
    if (playing && selected === points.length - 1) setPlaying(false);       // reached the end
  }, [selected, playing, points]);

  const play = () => {
    if (!points.length) return;
    if (!playing && (selected == null || selected >= points.length - 1)) select(0);
    setPlaying(!playing);
  };

  const toggle = (list: string[], set: (v: string[]) => void, v: string) =>
    set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const exportCsv = () => {
    const head = "n,time_utc,local_time,lat,lon,address,type,status,speed_kmh,received_utc,delivered_utc";
    const csvText = (v: string | null | undefined) => `"${(v ?? "").replace(/"/g, '""')}"`;
    const iso = (t: number | null) => (t ? new Date(t * 1000).toISOString() : "");
    const rows = points.map((p, i) => [i + 1, iso(p.t), csvText(fmtFull(p.t)), p.lat, p.lon,
      csvText((p.address ?? addressOf(p.lat, p.lon))?.full), p.pos_type ?? "", p.status,
      p.speed ?? "", iso(p.rx), iso(p.sent_at)].join(","));
    const blob = new Blob([[head, ...rows].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${device.name.replace(/[^\w.-]+/g, "_")}_${device.imei}_positions.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const available = Object.entries(data?.available_types ?? {}).sort((a, b) => b[1] - a[1]);
  const sel = selected != null ? points[selected] : null;
  // the page of one Tag shows only its route (or its last position when there is none); the overview keeps every Tag
  // (its own live pin is left out while the route is drawn: B marks where it ended)
  const mapDevices: Device[] = points.length ? (others ?? []).filter((o) => o.imei !== device.imei) : (others ?? [device]);

  return (
    <Card className="route-card"
      title={others ? <span id="route" className="route-title"><span className="route-title-name">{device.name}</span><LinkPill link={device.wialon.link} /></span>
        : <span id="route">Route history</span>}
      sub={data ? `${others ? "Route history · " : ""}${fmtN(data.total)} position${data.total === 1 ? "" : "s"} · ${fmtFull(data.start)} → ${fmtFull(data.end)}` : "Loading…"}
      actions={
        <div className="route-actions">
          <button className="btn btn-sm" onClick={exportCsv} disabled={!points.length} title="Download these positions as CSV">
            <Icon name="down" />CSV</button>
          {others && <Link className="btn btn-sm" href={`/tags/${device.imei}`}>Tag page<Icon name="chevron" /></Link>}
          {onClose && <button className="icon-btn" onClick={onClose} title="Back to the live map of all Tags" aria-label="Close the route"><Icon name="x" /></button>}
        </div>}>
      <div className="route-filters">
        <div className="rf-group">
          <span className="rf-label">Period</span>
          <Seg label="Period" value={preset} onChange={(v) => { setPreset(v); if (v === "custom" && data) { setFrom(toLocalInput(data.start * 1000)); setTo(toLocalInput(data.end * 1000)); } }}
            options={[["6h", "6 h"], ["24h", "24 h"], ["7d", "7 d"], ["30d", "30 d"], ["custom", "Custom"]]} />
          {preset === "custom" && (
            <span className="rf-dates">
              <input type="datetime-local" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
              <Icon name="arrow" />
              <input type="datetime-local" aria-label="To" value={to} min={from} max={toLocalInput(Date.now())} onChange={(e) => setTo(e.target.value)} />
            </span>
          )}
        </div>
        <div className="rf-group">
          <span className="rf-label">Source</span>
          <div className="chips">
            {available.length === 0 && <span className="muted small">—</span>}
            {available.map(([t, n]) => (
              <button key={t} className={`chip${types.includes(t) ? " on" : ""}`} aria-pressed={types.includes(t)}
                onClick={() => toggle(types, setTypes, t)}>{t}<span>{fmtN(n)}</span></button>
            ))}
          </div>
        </div>
        <div className="rf-group">
          <span className="rf-label">Delivery</span>
          <div className="chips">
            {STATUSES.map((s) => (
              <button key={s} className={`chip${statuses.includes(s) ? " on" : ""}`} aria-pressed={statuses.includes(s)}
                onClick={() => toggle(statuses, setStatuses, s)}>
                <i className="dot" style={{ background: POINT[s].color }} />{POINT[s].label}</button>
            ))}
          </div>
        </div>
        {(types.length > 0 || statuses.length > 0) && (
          <button className="btn btn-ghost btn-sm" onClick={() => { setTypes([]); setStatuses([]); }}>Clear filters</button>
        )}
      </div>

      {error && <p className="pad crit-text">{error}</p>}
      {data?.truncated && <p className="pad warn-text small">Too many positions: the map and list show {fmtN(points.length)} of {fmtN(data.total)}, evenly spread. Choose a shorter period to see them all.</p>}

      <div className="route-body">
        <div className="route-map">
          <TagMap devices={mapDevices} focus={device.imei} track={points as Position[]} selected={selected}
            onPick={(i) => { setPlaying(false); select(i, true); }} onSelect={onPickTag} showPoints={showPoints}
            pathMode={pathMode} flyTo={fly} className="map-route" />
          {loading && <div className="route-loading"><span className="spinner dark" />Loading positions…</div>}
          {!loading && data && !points.length && (
            <div className="route-empty"><Icon name="map" /><b>No position in this period</b>
              <span>{types.length || statuses.length ? "Nothing matches the filters." : "The Tag sent nothing between these times."}</span></div>
          )}
          <div className="map-legend route-legend">
            <span><i className="route-key start">A</i>Start</span>
            <span><i className="route-key finish">B</i>End</span>
            {STATUSES.map((s) => <span key={s}><i className="dot" style={{ background: POINT[s].color }} />{POINT[s].label}</span>)}
            <span className="legend-controls">
              <Seg label="Route line" value={pathMode} onChange={setPathMode}
                options={[["full", "Whole route"], ["progress", "Up to the point"], ["none", "No line"]]} />
              <label className="toggle"><input type="checkbox" checked={showPoints} onChange={(e) => setShowPoints(e.target.checked)} />Points</label>
            </span>
          </div>
        </div>

        <PositionList points={points} selected={selected} newestFirst={newestFirst} setNewestFirst={setNewestFirst}
          onSelect={(i) => { setPlaying(false); select(i, true); }} />
      </div>

      <div className="replay" aria-label="Replay the route">
        <button className="replay-play" onClick={play} disabled={points.length < 2} aria-label={playing ? "Pause" : "Replay the route"}>
          <Icon name={playing ? "pause" : "play"} />
        </button>
        <div className="replay-track">
          <input type="range" min={0} max={Math.max(0, points.length - 1)} value={selected ?? Math.max(0, points.length - 1)}
            disabled={points.length < 2} aria-label="Position in the route"
            onChange={(e) => { setPlaying(false); select(Number(e.target.value)); }} />
          <div className="replay-labels">
            <span>{points.length ? fmtFull(points[0].t) : "—"}</span>
            <b>{sel ? `#${selected! + 1} · ${fmtFull(sel.t)}` : points.length ? `${fmtN(points.length)} positions, start to end` : ""}</b>
            <span>{points.length ? fmtFull(points[points.length - 1].t) : "—"}</span>
          </div>
        </div>
        <Seg label="Replay speed" value={speed} onChange={setSpeed} options={SPEEDS.map((s) => [s, `${s}×`] as [typeof s, string])} />
        <button className="icon-btn" title="Previous position" aria-label="Previous position" disabled={!points.length}
          onClick={() => { setPlaying(false); select(Math.max(0, (selected ?? points.length) - 1)); }}><Icon name="chevron-left" /></button>
        <button className="icon-btn" title="Next position" aria-label="Next position" disabled={!points.length}
          onClick={() => { setPlaying(false); select(Math.min(points.length - 1, (selected ?? -1) + 1)); }}><Icon name="chevron" /></button>
      </div>
    </Card>
  );
}

/** Every position of the period, newest or oldest first; only the visible rows are drawn. */
function PositionList({ points, selected, onSelect, newestFirst, setNewestFirst }:
  { points: HistoryPoint[]; selected: number | null; onSelect: (i: number) => void;
    newestFirst: boolean; setNewestFirst: (v: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(480);
  const n = points.length;
  const indexAt = (row: number) => (newestFirst ? n - 1 - row : row);
  const rowOf = (i: number) => (newestFirst ? n - 1 - i : i);

  useLayoutEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  // keep the selected row in view (map click, replay)
  useEffect(() => {
    const el = box.current;
    if (!el || selected == null) return;
    const top = rowOf(selected) * ROW;
    if (top < el.scrollTop || top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top - el.clientHeight / 2 + ROW / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, newestFirst]);

  const first = Math.max(0, Math.floor(scroll / ROW) - 6);
  const last = Math.min(n, Math.ceil((scroll + height) / ROW) + 6);
  useAddresses();
  // look up the addresses of the rows on screen (and of the selected point)
  useEffect(() => {
    const shown = Array.from({ length: Math.max(0, last - first) }, (_, k) => points[indexAt(first + k)]).filter(Boolean);
    if (selected != null && points[selected]) shown.push(points[selected]);
    const t = setTimeout(() => requestAddresses(shown), 200);       // not while scrolling fast
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, last, points, selected, newestFirst]);

  const onKey = (e: React.KeyboardEvent) => {
    if (!n || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const row = selected == null ? -1 : rowOf(selected);
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : Math.min(n - 1, Math.max(0, row + (e.key === "ArrowDown" ? 1 : -1)));
    onSelect(indexAt(next));
  };

  return (
    <div className="plist">
      <div className="plist-head">
        <b>Positions</b><span className="muted small">{fmtN(n)}</span>
        <button className="btn btn-ghost btn-sm" onClick={() => setNewestFirst(!newestFirst)} title="Change the order">
          <Icon name={newestFirst ? "down" : "up"} />{newestFirst ? "Newest first" : "Oldest first"}</button>
      </div>
      <div className="plist-body" ref={box} tabIndex={0} role="listbox" aria-label="Positions of the period"
        aria-activedescendant={selected != null ? `pt-${selected}` : undefined}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)} onKeyDown={onKey}>
        <div style={{ height: n * ROW, position: "relative" }}>
          {Array.from({ length: Math.max(0, last - first) }, (_, k) => {
            const row = first + k, i = indexAt(row), p = points[i];
            const prev = points[i - 1];
            const st = POINT[p.status] ?? POINT.pending;
            const gap = prev ? p.t - prev.t : null;
            const addr = p.address ?? addressOf(p.lat, p.lon);
            const coords = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
            return (
              <div key={p.id} id={`pt-${i}`} role="option" aria-selected={i === selected}
                className={`prow${i === selected ? " on" : ""}${gap != null && gap >= 3600 ? " after-gap" : ""}`}
                style={{ top: row * ROW }} onClick={() => onSelect(i)}>
                <span className={`prow-n${i === 0 ? " start" : i === n - 1 ? " finish" : ""}`}>{i === 0 ? "A" : i === n - 1 ? "B" : i + 1}</span>
                <span className="prow-main">
                  <b>{fmtFull(p.t)}</b>
                  <span className="prow-sub">
                    <i className="dot" style={{ background: st.color }} title={st.label} />
                    {p.pos_type && <span className="type-tag">{p.pos_type}</span>}
                    {addr?.short
                      ? <span className="prow-addr" title={`${addr.full ?? addr.short}\n${coords}`}>{addr.short}</span>
                      : <span className={`mono${addr ? "" : " addr-wait"}`} title={addr ? "No street address here" : "Looking up the address…"}>{coords}</span>}
                  </span>
                </span>
                <span className={`prow-gap${gap != null && gap >= 3600 ? " long" : ""}`} title="Time since the previous position">
                  {gap == null ? "start" : `+${span(gap)}`}</span>
              </div>
            );
          })}
        </div>
        {!n && <p className="muted small plist-empty">No positions.</p>}
      </div>
    </div>
  );
}

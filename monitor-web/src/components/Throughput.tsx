"use client";

import { useEffect, useRef, useState } from "react";
import { useOverview } from "./OverviewProvider";
import { Card, Seg } from "./ui";
import { bridge } from "@/lib/api";
import { fmtN, fmtTime } from "@/lib/format";

interface Bucket { t: number; received: number; sent: number }

function niceStep(v: number) {
  const raw = Math.max(1, v / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

function label(t: number, bucket: number, hours: number, long = false) {
  const d = new Date(t * 1000);
  if (hours <= 48) {
    return long ? `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${fmtTime(t)}–${fmtTime(t + bucket)}` : fmtTime(t);
  }
  return long ? d.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function Throughput() {
  const { tick } = useOverview();
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<{ bucket: number; series: Bucket[] } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(420);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (tick % 4 !== 1 && data && data.series.length) return;     // every 4th overview refresh (~1 min)
    bridge<{ bucket: number; series: Bucket[] }>(`monitor/api/throughput?hours=${hours}`).then(setData).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, hours]);

  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(260, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const series = data?.series ?? [];
  const bucket = data?.bucket ?? 3600;
  const W = width, H = 200, m = { l: 36, r: 6, t: 8, b: 22 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const peak = Math.max(1, ...series.map((s) => Math.max(s.received, s.sent)));
  const step = niceStep(peak), max = Math.ceil(peak / step) * step;
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const n = Math.max(1, series.length), gw = iw / n;
  const bw = Math.max(1.5, Math.min(10, (gw - 4) / 2));
  const y = (v: number) => m.t + ih - (v / max) * ih;
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 64))));
  const bar = (x: number, v: number) => {
    if (!v) return "";
    const top = y(v), h = m.t + ih - top, r = Math.min(2, bw / 2, h);
    return `M${x},${m.t + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${m.t + ih} Z`;
  };
  const tot = series.reduce((a, s) => ({ r: a.r + s.received, s: a.s + s.sent }), { r: 0, s: 0 });
  const unit = bucket === 3600 ? "hour" : `${bucket / 3600} hours`;
  const hv = hover != null ? series[hover] : null;

  return (
    <Card title="Throughput" sub={`Points per ${unit}`}
      actions={<Seg label="Throughput period" value={hours} onChange={setHours} options={[[24, "24 h"], [168, "7 d"], [720, "30 d"]]} />}>
      <div className="legend">
        <span><i style={{ background: "var(--s-received)" }} />Received <b>{fmtN(tot.r)}</b></span>
        <span><i style={{ background: "var(--s-sent)" }} />Delivered <b>{fmtN(tot.s)}</b></span>
      </div>
      <div className="chart" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Points received and delivered per ${unit}`} onMouseLeave={() => setHover(null)}>
          <g className="grid">{ticks.map((t) => <line key={t} x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} />)}</g>
          <g className="axis">
            {ticks.map((t) => <text key={t} x={m.l - 6} y={y(t) + 3.5} textAnchor="end">{fmtN(t)}</text>)}
            {series.map((s, i) => i % every === 0 &&
              <text key={s.t} x={m.l + i * gw + gw / 2} y={H - 6} textAnchor="middle">{label(s.t, bucket, hours)}</text>)}
          </g>
          {series.map((s, i) => {
            const x0 = m.l + i * gw + (gw - (2 * bw + 2)) / 2;
            return (
              <g key={s.t}>
                <path d={bar(x0, s.received)} fill="var(--s-received)" />
                <path d={bar(x0 + bw + 2, s.sent)} fill="var(--s-sent)" />
              </g>
            );
          })}
          <line className="baseline" x1={m.l} x2={W - m.r} y1={m.t + ih} y2={m.t + ih} />
          {series.map((s, i) => (
            <rect key={s.t} className={`hit${hover === i ? " on" : ""}`} x={m.l + i * gw} y={m.t} width={gw} height={ih} rx={3}
              onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
        {hv && (
          <div className="chart-tip" style={{ left: Math.min(Math.max(8, m.l + (hover! + 0.5) * gw - 80), W - 170) }}>
            <div className="t">{label(hv.t, bucket, hours, true)}</div>
            <div><span><i style={{ background: "var(--s-received)" }} />Received</span><b>{fmtN(hv.received)}</b></div>
            <div><span><i style={{ background: "var(--s-sent)" }} />Delivered</span><b>{fmtN(hv.sent)}</b></div>
          </div>
        )}
      </div>
      <details className="table-view">
        <summary>Show as table</summary>
        <div className="tbl-scroll">
          <table>
            <thead><tr><th>Period</th><th>Received</th><th>Delivered</th></tr></thead>
            <tbody>{[...series].reverse().map((s) => <tr key={s.t}><td>{label(s.t, bucket, hours, true)}</td><td>{fmtN(s.received)}</td><td>{fmtN(s.sent)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

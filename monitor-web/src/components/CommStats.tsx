"use client";

import { useState } from "react";
import { Icon } from "./Icon";
import { Card, Pill, Seg } from "./ui";
import { fmtFull, fmtN, span } from "@/lib/format";
import type { History } from "@/lib/types";

function rhythm(median: number | undefined): { tone: "good" | "warn" | "crit"; label: string } | null {
  if (median == null) return null;
  if (median <= 15 * 60) return { tone: "good", label: "Regular" };
  if (median <= 60 * 60) return { tone: "warn", label: "Sparse" };
  return { tone: "crit", label: "Rare" };
}

function Tile({ icon, label, value, sub, extra }:
  { icon: string; label: string; value: React.ReactNode; sub?: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="ctile">
      <span className="ctile-label"><Icon name={icon} />{label}{extra}</span>
      <span className="ctile-value">{value}</span>
      {sub && <span className="ctile-sub">{sub}</span>}
    </div>
  );
}

/** Vertical bars with a hover tip; labels under every `every`-th bar. */
function Columns({ data, label, tip, every }:
  { data: number[]; label: (i: number) => string; tip: (i: number) => string; every: number }) {
  const max = Math.max(1, ...data);
  return (
    <div className="cols" role="img" aria-label="Chart">
      <div className="cols-plot">
        {[1, 0.5].map((f) => <span key={f} className="cols-grid" style={{ bottom: `${f * 100}%` }}><em>{fmtN(Math.round(max * f))}</em></span>)}
        {data.map((v, i) => (
          <div key={i} className="col" data-tip={tip(i)} aria-label={tip(i)}>
            <span className="col-bar" style={{ height: `${(v / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="cols-axis">
        {data.map((_, i) => <span key={i}>{i % every === 0 ? label(i) : ""}</span>)}
      </div>
    </div>
  );
}

export function CommStats({ history, onGap }: { history: History | null; onGap?: (t: number) => void }) {
  const [view, setView] = useState<"hour" | "day">("hour");
  if (!history) return null;
  const s = history.stats;
  const days = Math.max(1 / 24, (history.end - history.start) / 86400);
  const r = rhythm(s.interval?.median);
  const totalGaps = s.distribution.reduce((a, b) => a + b.count, 0);
  const byDay = s.by_day.length > 1;
  const showDay = view === "day" && byDay;

  return (
    <Card className="comm-card" title="Communication"
      sub={`How often this Tag reports, over the ${fmtN(s.count)} position${s.count === 1 ? "" : "s"} of the route above`}>
      {s.count < 2 ? (
        <p className="pad muted">At least two positions are needed to measure how the Tag communicates. Choose a longer period.</p>
      ) : (
        <>
          <div className="ctiles">
            <Tile icon="pulse" label="Reports every" value={span(s.interval?.avg)}
              extra={r && <Pill tone={r.tone}>{r.label}</Pill>}
              sub={<>median <b>{span(s.interval?.median)}</b> · 9 in 10 within <b>{span(s.interval?.p90)}</b></>} />
            <Tile icon="clock" label="Longest silence" value={span(s.longest_gaps[0]?.seconds)}
              sub={s.longest_gaps[0] ? <>{fmtFull(s.longest_gaps[0].from)} → {fmtFull(s.longest_gaps[0].to)}</> : "—"} />
            <Tile icon="map" label="Positions" value={fmtN(s.count)}
              sub={<>≈ <b>{fmtN(Math.round(s.count / days))}</b> per day</>} />
            <Tile icon="route" label="Distance" value={s.distance_m >= 1000 ? `${(s.distance_m / 1000).toFixed(1)} km` : `${fmtN(s.distance_m)} m`}
              sub="approximate, along the positions" />
            <Tile icon="inbox" label="Jimi → bridge" value={span(s.jimi_delay?.median)}
              sub={s.jimi_delay ? <>median delay · average <b>{span(s.jimi_delay.avg)}</b></> : "no data"} />
            <Tile icon="send" label="Bridge → Wialon" value={span(s.wialon_delay?.median)}
              sub={s.wialon_delay ? <>median delay · average <b>{span(s.wialon_delay.avg)}</b></> : "nothing delivered in this period"} />
          </div>

          <div className="cgrid">
            <section className="cpanel">
              <h3>Time between positions</h3>
              <p className="muted small">How long the Tag waited before sending its next position</p>
              <div className="hbars">
                {s.distribution.map((b) => {
                  const pct = totalGaps ? (b.count / totalGaps) * 100 : 0;
                  return (
                    <div key={b.label} className="hbar" title={`${b.label}: ${fmtN(b.count)} (${pct.toFixed(0)} %)`}>
                      <span className="hbar-label">{b.label}</span>
                      <span className="hbar-track"><span className="hbar-fill" style={{ width: `${pct}%` }} /></span>
                      <span className="hbar-value">{fmtN(b.count)}<em>{pct.toFixed(0)} %</em></span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="cpanel">
              <div className="cpanel-head">
                <div><h3>{showDay ? "Positions per day" : "Positions by hour of day"}</h3>
                  <p className="muted small">{showDay ? "How many positions each day" : "When the Tag is active (your local time)"}</p></div>
                {byDay && <Seg label="Group by" value={view} onChange={setView} options={[["hour", "Hour"], ["day", "Day"]]} />}
              </div>
              {showDay ? (
                <Columns data={s.by_day.map((d) => d.count)} every={Math.ceil(s.by_day.length / 8)}
                  label={(i) => new Date(s.by_day[i].day * 1000).toLocaleDateString([], { day: "2-digit", month: "short" })}
                  tip={(i) => `${new Date(s.by_day[i].day * 1000).toLocaleDateString([], { weekday: "short", day: "2-digit", month: "short" })}: ${fmtN(s.by_day[i].count)} positions`} />
              ) : (
                <Columns data={s.by_hour} every={3} label={(i) => `${String(i).padStart(2, "0")}h`}
                  tip={(i) => `${String(i).padStart(2, "0")}:00–${String(i).padStart(2, "0")}:59: ${fmtN(s.by_hour[i])} positions`} />
              )}
            </section>

            <section className="cpanel">
              <h3>Longest silences</h3>
              <p className="muted small">Click one to see where the Tag was on the route</p>
              <ol className="gaps">
                {s.longest_gaps.map((g, i) => (
                  <li key={g.from}>
                    <button onClick={() => onGap?.(g.from)}>
                      <span className="gap-rank">{i + 1}</span>
                      <span className="gap-main"><b>{span(g.seconds)}</b><span className="muted small">{fmtFull(g.from)} → {fmtFull(g.to)}</span></span>
                      <span className="gap-bar"><span style={{ width: `${(g.seconds / s.longest_gaps[0].seconds) * 100}%` }} /></span>
                    </button>
                  </li>
                ))}
              </ol>
              {s.silent_at_end > (s.interval?.p90 ?? Infinity) && history.end >= Date.now() / 1000 - 120 && (
                <p className="gap-now"><Icon name="alert" />Silent for {span(s.silent_at_end)} now</p>
              )}
            </section>
          </div>
        </>
      )}
    </Card>
  );
}

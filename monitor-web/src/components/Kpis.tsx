"use client";

import { Icon } from "./Icon";
import { ago, fmtDateTime, fmtN, toMs } from "@/lib/format";
import type { Overview } from "@/lib/types";

function Kpi({ icon, label, value, foot, tone = "", bar }:
  { icon: string; label: string; value: React.ReactNode; foot: React.ReactNode; tone?: string; bar?: React.ReactNode }) {
  return (
    <div className={`kpi ${tone}`}>
      <div className="kpi-label"><Icon name={icon} />{label}</div>
      <div className="kpi-value">{value}</div>
      {bar}
      <div className="kpi-foot">{foot}</div>
    </div>
  );
}

function Bar({ parts, label }: { parts: Array<[number, string]>; label: string }) {
  return (
    <div className="kpi-bar" role="img" aria-label={label}>
      {parts.filter(([n]) => n > 0).map(([n, c], i) => <span key={i} style={{ flex: n, background: c }} />)}
    </div>
  );
}

export function Kpis({ o }: { o: Overview }) {
  const t = o.totals;
  const pushAge = o.last_push_at ? (Date.now() - (toMs(o.last_push_at) ?? 0)) / 1000 : null;
  const pct = t.received_24h ? Math.round((100 * t.sent_24h) / t.received_24h) : null;
  return (
    <section className="kpis" aria-label="Key figures">
      <Kpi icon="link" label="Linked to Wialon" value={<>{t.linked}<small> / {t.tags}</small></>}
        tone={t.not_linked ? "attn" : ""}
        bar={<Bar label={`${t.linked} linked, ${t.not_linked} not in Wialon, ${t.unknown} not checked`}
          parts={[[t.linked, "var(--good)"], [t.not_linked, "var(--crit)"], [t.unknown, "var(--neutral)"]]} />}
        foot={<>{t.not_linked} not in Wialon<span className="sep">·</span>{t.unknown} not checked</>} />
      <Kpi icon="pulse" label="Communicating · 24 h" value={<>{t.active}<small> / {t.tags}</small></>}
        bar={<Bar label={`${t.active} communicating, ${t.silent} silent`} parts={[[t.active, "var(--good)"], [t.silent, "var(--warn)"]]} />}
        foot={<>{t.silent} silent<span className="sep">·</span>{t.in_jimi} seen in the Jimi account</>} />
      <Kpi icon="down" label="Points received · 24 h" value={fmtN(t.received_24h)}
        foot={`${fmtN(o.webhook.requests)} Jimi push${o.webhook.requests === 1 ? "" : "es"} since start`} />
      <Kpi icon="up" label="Delivered to Wialon · 24 h" value={fmtN(t.sent_24h)}
        foot={pct == null ? "Nothing received yet" : `${pct}% of points received`} />
      <Kpi icon="queue" label="Waiting to send" value={fmtN(t.pending)} tone={t.blocked_pending ? "alert" : ""}
        foot={t.blocked_pending ? `${fmtN(t.blocked_pending)} blocked: Tags not in Wialon` : "Queue is clear"} />
      <Kpi icon="inbox" label="Last Jimi push" value={o.last_push_at ? ago(o.last_push_at) : "—"}
        tone={pushAge != null && pushAge > 6 * 3600 ? "alert" : ""}
        foot={o.last_push_at ? fmtDateTime(o.last_push_at) : "No push recorded yet"} />
    </section>
  );
}

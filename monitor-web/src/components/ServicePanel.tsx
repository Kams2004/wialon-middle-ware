"use client";

import { useState } from "react";
import { useOverview } from "./OverviewProvider";
import { useSession } from "./Session";
import { Card, toast } from "./ui";
import { bridge } from "@/lib/api";
import { ago, duration, fmtDateTime, fmtN } from "@/lib/format";
import type { Overview } from "@/lib/types";

export function ServicePanel({ o }: { o: Overview }) {
  const { refresh } = useOverview();
  const { can } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [since, setSince] = useState("");

  const act = async (name: string, fn: () => Promise<string>) => {
    setBusy(name);
    try { toast(await fn()); await refresh(); } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };

  const checkLinks = () => act("links", async () => {
    const r = await bridge<{ results: Record<string, string> }>("monitor/api/wialon/check", { method: "POST", body: {} });
    const v = Object.values(r.results);
    return `Checked ${v.length} Tags: ${v.filter((x) => x === "linked").length} linked, ${v.filter((x) => x === "not_linked").length} not in Wialon`;
  });
  const reconcile = () => act("reconcile", async () => {
    const from = since ? new Date(since) : null;      // local time picked in the browser
    await bridge(`monitor/api/reconcile${from ? `?since=${encodeURIComponent(from.toISOString())}` : ""}`, { method: "POST" });
    return from ? `Re-reading every Tag's Jimi history since ${from.toLocaleString()}…` : "Checking the Jimi API for missed points…";
  });
  const resume = () => act("resume", async () => {
    if (!confirm("Switch Jimi API polling back on? Use this if Jimi stopped pushing to the webhook.")) return "Cancelled";
    await bridge("bridge/polling/resume", { method: "POST" });
    return "Polling resumed";
  });

  const Row = ({ k, children }: { k: string; children: React.ReactNode }) => <><dt>{k}</dt><dd>{children}</dd></>;
  return (
    <Card title="Service" sub="Configuration, safety nets and controls">
      <dl className="facts">
        <Row k="Mode"><b>{o.mode}</b>{o.polling_active ? " · polling the Jimi API" : " · Jimi pushes to the webhook"}</Row>
        {o.webhook_live_since && <Row k="Webhook live since">{fmtDateTime(o.webhook_live_since)}</Row>}
        <Row k="Missed-data recovery">
          {!o.jimi_api ? "Off (no Jimi API credentials)"
            : o.polling_active ? "Not needed while polling"
            : `Every ${duration(o.reconcile_interval)} · last ${ago(o.last_reconcile_at)}`}
        </Row>
        {o.last_poll_error && <Row k="Jimi API error"><span className="crit-text">{o.last_poll_error}</span></Row>}
        <Row k="Wialon link check">Every {duration(o.link_check_interval)} · last {ago(o.last_link_check_at)}</Row>
        <Row k="Pushes since start">{fmtN(o.webhook.requests)} · {fmtN(o.webhook.accepted)} new · {fmtN(o.webhook.duplicates)} dup · {fmtN(o.webhook.invalid)} invalid</Row>
        <Row k="Webhook path"><code>{o.webhook_path}</code></Row>
        <Row k="Wialon IPS server"><code>{o.wialon_ips}</code></Row>
        <Row k="Bridge started">{fmtDateTime(o.started_at)}</Row>
        <Row k="History kept">{o.keep_sent_days} d delivered · {o.max_pending_days} d undelivered · {o.event_days} d activity</Row>
      </dl>
      {can("operator") && <div className="service-actions">
        <button className="btn" disabled={!!busy} onClick={checkLinks}>{busy === "links" ? "Checking…" : "Check all Wialon links"}</button>
        {o.jimi_api && (
          <div className="recover">
            <label className="muted small" htmlFor="recover-since">Recover missed data from Jimi, since (optional)</label>
            <div className="inline-form">
              <input id="recover-since" type="datetime-local" value={since} onChange={(e) => setSince(e.target.value)}
                max={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)} />
              <button className="btn" disabled={!!busy} onClick={reconcile}>{busy === "reconcile" ? "Starting…" : "Recover"}</button>
            </div>
          </div>
        )}
        {o.mode === "hybrid" && !o.polling_active && <button className="btn" disabled={!!busy} onClick={resume}>Resume Jimi polling</button>}
      </div>}
    </Card>
  );
}

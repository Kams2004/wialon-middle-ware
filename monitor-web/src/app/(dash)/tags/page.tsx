"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ApprovalPanel } from "@/components/ApprovalPanel";
import { Icon } from "@/components/Icon";
import { LoadingState } from "@/components/Loading";
import { useOverview } from "@/components/OverviewProvider";
import { useSession } from "@/components/Session";
import { Card, CommPill, Dot, ImeiText, LinkPill, toast, useNow } from "@/components/ui";
import { bridge } from "@/lib/api";
import { ago, fmtN } from "@/lib/format";
import { TONE_COLOR, deviceTone } from "@/lib/status";
import type { Device } from "@/lib/types";

type Filter = "all" | "linked" | "not_linked" | "unknown" | "active" | "silent" | "not_allowed";

const FILTERS: Array<{ key: Filter; label: string; tone: string; test: (d: Device) => boolean; help: string }> = [
  { key: "linked", label: "Linked to Wialon", tone: "good", test: (d) => d.wialon.link === "linked", help: "Wialon accepts their data" },
  { key: "not_linked", label: "Not in Wialon", tone: "crit", test: (d) => d.wialon.link === "not_linked", help: "Need a Wialon IPS unit" },
  { key: "unknown", label: "Not checked", tone: "neutral", test: (d) => d.wialon.link === "unknown", help: "Not tested yet" },
  { key: "active", label: "Communicating", tone: "good", test: (d) => d.allowed && d.communication.state === "active", help: "Sent a point in 24 h" },
  { key: "silent", label: "Silent", tone: "warn", test: (d) => d.allowed && d.communication.state !== "active", help: "Nothing for 24 h+" },
  { key: "not_allowed", label: "Not allowed", tone: "neutral", test: (d) => !d.allowed, help: "Kept, never sent" },
];

export default function TagsPage() {
  const { data, refresh } = useOverview();
  const { can } = useSession();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  useNow();

  const rows = useMemo(() => {
    if (!data) return [];
    const f = FILTERS.find((x) => x.key === filter);
    return data.devices
      .filter((d) => (!f || f.test(d)) &&
        (!q || `${d.name} ${d.imei} ${d.jimi.name ?? ""}`.toLowerCase().includes(q.toLowerCase())))
      .sort((a, b) => Number(b.allowed) - Number(a.allowed) || a.name.localeCompare(b.name));
  }, [data, filter, q]);

  if (!data) return <LoadingState />;

  const check = async (imeis?: string[]) => {
    setChecking(imeis ? imeis[0] : "*");
    try {
      const r = await bridge<{ results: Record<string, string> }>("monitor/api/wialon/check", { method: "POST", body: imeis ? { imeis } : {} });
      const v = Object.values(r.results);
      toast(imeis ? `Wialon says: ${v[0] === "linked" ? "linked" : v[0] === "not_linked" ? "not in Wialon" : v[0]}`
        : `Checked ${v.length} Tags: ${v.filter((x) => x === "linked").length} linked, ${v.filter((x) => x === "not_linked").length} not in Wialon`);
      await refresh();
    } catch (e) { toast((e as Error).message); } finally { setChecking(null); }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Tag registry</h1>
          <p className="muted">Every Tag the bridge knows: what Jimi reports, whether Wialon accepts it, and whether it communicates.</p>
        </div>
        <div className="head-actions">
          <Link className="btn" href="/reports/jimi" title="Printable list of the Tags Jimi pushed"><Icon name="printer" />Pushed by Jimi</Link>
          <Link className="btn" href="/reports/wialon" title="Printable list of the Tags whose positions Wialon accepted"><Icon name="printer" />Delivering to Wialon</Link>
          {can("operator") && <button className="btn btn-primary" disabled={!!checking} onClick={() => check()}>
            <Icon name="link" />{checking === "*" ? "Checking Wialon…" : "Check all Wialon links"}
          </button>}
        </div>
      </div>

      <ApprovalPanel />

      <div className="summary">
        {FILTERS.map((f) => {
          const n = data.devices.filter(f.test).length;
          return (
            <button key={f.key} className={`sum ${f.tone}${filter === f.key ? " on" : ""}`} aria-pressed={filter === f.key}
              onClick={() => setFilter(filter === f.key ? "all" : f.key)}>
              <span className="sum-n">{n}</span><span className="sum-l">{f.label}</span><span className="sum-h">{f.help}</span>
            </button>
          );
        })}
      </div>

      <Card>
        <div className="toolbar">
          <input className="search" type="search" placeholder="Search name, Jimi name or IMEI" aria-label="Search Tags"
            value={q} onChange={(e) => setQ(e.target.value)} />
          {filter !== "all" && <button className="btn btn-ghost" onClick={() => setFilter("all")}>Show all</button>}
          <span className="muted small">{rows.length} of {data.devices.length}</span>
        </div>
        <div className="table-wrap">
          <table className="reg">
            <thead>
              <tr><th>Tag</th><th>Jimi</th><th>Wialon</th><th>Communication</th><th className="num">24 h in / out</th><th className="num">Waiting</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.imei} onClick={() => router.push(`/tags/${d.imei}`)} tabIndex={0}
                  onKeyDown={(e) => { if (e.key === "Enter") router.push(`/tags/${d.imei}`); }}>
                  <td>
                    <div className="cell-tag"><Dot color={TONE_COLOR[deviceTone(d)]} />
                      <div><div className="tag-name">{d.name}</div><ImeiText imei={d.imei} /></div></div>
                  </td>
                  <td>
                    {d.jimi.seen_at ? (
                      <div className="cell-stack">
                        <span>{d.jimi.name || "—"}</span>
                        <span className="muted small">
                          {d.jimi.online == null ? "" : d.jimi.online ? "online" : "offline"}
                          {d.jimi.battery != null && <> · <Icon name="battery" size={13} /> {Math.round(d.jimi.battery)}%</>}
                          {d.jimi.expired && <span className="crit-text"> · subscription expired</span>}
                        </span>
                      </div>
                    ) : <span className="muted small">{d.allowed ? "not seen via the Jimi API" : "—"}</span>}
                  </td>
                  <td>
                    <div className="cell-stack">
                      <LinkPill link={d.wialon.link} />
                      <span className="muted small">{d.wialon.checked_at ? `checked ${ago(d.wialon.checked_at)}` : "never checked"}</span>
                    </div>
                  </td>
                  <td>
                    <div className="cell-stack">
                      <CommPill state={d.communication.state} />
                      <span className="muted small">{d.communication.last_received_at ? `last point ${ago(d.communication.last_received_at)}` : "no point yet"}</span>
                    </div>
                  </td>
                  <td className="num">{fmtN(d.counts.received_24h)} / {fmtN(d.counts.sent_24h)}</td>
                  <td className={`num${d.counts.pending && d.wialon.link !== "linked" ? " warn-text" : ""}`}>{fmtN(d.counts.pending)}</td>
                  <td className="actions" onClick={(e) => e.stopPropagation()}>
                    {d.allowed && can("operator") && (
                      <button className="btn btn-sm" disabled={!!checking} onClick={() => check([d.imei])} title="Test this Tag's Wialon login now">
                        {checking === d.imei ? "Checking…" : "Check"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="empty">No Tags match.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

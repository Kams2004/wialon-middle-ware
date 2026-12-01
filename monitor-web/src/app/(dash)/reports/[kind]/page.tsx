"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { useOverview } from "@/components/OverviewProvider";
import { useSession } from "@/components/Session";
import { Seg } from "@/components/ui";
import { bridge } from "@/lib/api";
import { fmtFull, fmtN, toLocalInput } from "@/lib/format";
import { addressOf, requestAddresses, seedAddresses, useAddresses } from "@/lib/places";
import { LINK } from "@/lib/status";
import type { Link as WialonLink, Position } from "@/lib/types";

interface Row {
  imei: string; name: string; label: string; allowed: boolean; wialon_link: WialonLink;
  received: number; first_received_at: number | null; last_received_at: number | null;
  delivered: number; first_delivered_at: number | null; last_delivered_at: number | null;
  refused: number; pending_now: number; position: Position | null;
}
interface Report { start: number; end: number; generated_at: number; tags: Row[] }

type Kind = "jimi" | "wialon";
type Preset = "24h" | "7d" | "30d" | "custom";
const PRESET_S = { "24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400 } as const;

const TEXT: Record<Kind, { title: string; lead: string; other: string; otherLead: string; empty: string; otherShort: string }> = {
  jimi: {
    title: "Tags pushed by Jimi",
    lead: "Tags whose positions Jimi pushed to the bridge during the period.",
    other: "Expected but not pushed",
    otherShort: "expected but not pushed",
    otherLead: "Tags on the allowlist that Jimi did not push during the period.",
    empty: "Jimi pushed no positions during this period.",
  },
  wialon: {
    title: "Tags delivering to Wialon",
    lead: "Tags whose positions Wialon accepted during the period.",
    other: "Pushed by Jimi but not delivered",
    otherShort: "pushed by Jimi, none delivered",
    otherLead: "Tags that sent positions during the period of which Wialon accepted none, and why.",
    empty: "Wialon accepted no positions during this period.",
  },
};

function reason(r: Row): string {
  if (!r.allowed) return "Not on the allowlist: never sent to Wialon";
  if (r.wialon_link === "not_linked") return "Wialon refuses its login: no Wialon IPS unit with this IMEI";
  if (r.refused) return `Wialon refused ${fmtN(r.refused)} position(s)`;
  if (r.pending_now) return `${fmtN(r.pending_now)} position(s) waiting to be sent`;
  return "Not delivered yet";
}

const linkLabel = (r: Row) => (r.allowed ? LINK[r.wialon_link]?.label ?? r.wialon_link : "Not allowed");

export default function ReportPage() {
  const { kind: raw } = useParams<{ kind: string }>();
  const kind: Kind = raw === "wialon" ? "wialon" : "jimi";
  const t = TEXT[kind];
  const { data: overview } = useOverview();
  const { user } = useSession();
  const [preset, setPreset] = useState<Preset>("24h");
  const [from, setFrom] = useState(() => toLocalInput(Date.now() - 86400_000));
  const [to, setTo] = useState(() => toLocalInput(Date.now()));
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  useAddresses();

  useEffect(() => {
    const end = preset === "custom" ? Math.floor(new Date(to).getTime() / 1000) : Math.floor(Date.now() / 1000);
    const start = preset === "custom" ? Math.floor(new Date(from).getTime() / 1000) : end - PRESET_S[preset];
    if (!(start < end)) { setError("The start must be before the end."); return; }
    let off = false;
    setReport(null);
    bridge<Report>(`monitor/api/report?start=${start}&end=${end}`).then((r) => {
      if (off) return;
      seedAddresses(r.tags.flatMap((x) => (x.position ? [x.position] : [])));
      requestAddresses(r.tags.flatMap((x) => (x.position ? [x.position] : [])));
      setReport(r); setError("");
    }).catch((e) => { if (!off) setError((e as Error).message); });
    return () => { off = true; };
  }, [preset, from, to]);

  const { main, other } = useMemo(() => {
    const tags = report?.tags ?? [];
    if (kind === "jimi") {
      return {
        main: tags.filter((r) => r.received > 0).sort((a, b) => b.received - a.received),
        other: tags.filter((r) => r.received === 0 && r.allowed),
      };
    }
    return {
      main: tags.filter((r) => r.delivered > 0).sort((a, b) => b.delivered - a.delivered),
      other: tags.filter((r) => r.delivered === 0 && r.received > 0),
    };
  }, [report, kind]);

  const total = main.reduce((n, r) => n + (kind === "jimi" ? r.received : r.delivered), 0);
  const ours = main.filter((r) => r.allowed).length;
  const addr = (r: Row) => {
    const p = r.position;
    if (!p) return "—";
    return (p.address ?? addressOf(p.lat, p.lon))?.short ?? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
  };
  const everReceived = (imei: string) => overview?.devices.find((d) => d.imei === imei)?.communication.last_received_at ?? null;

  const csv = () => {
    if (!report) return;
    const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const iso = (s: number | null) => (s ? new Date(s * 1000).toISOString() : "");
    const head = kind === "jimi"
      ? ["section", "name", "imei", "allowlist", "wialon_link", "points_received", "first_received_utc", "last_received_utc", "last_position"]
      : ["section", "name", "imei", "wialon_link", "points_delivered", "first_delivered_utc", "last_delivered_utc", "waiting_now", "last_position", "reason"];
    const line = (section: string, r: Row) => (kind === "jimi"
      ? [section, r.name, r.imei, r.allowed ? "yes" : "no", linkLabel(r), r.received, iso(r.first_received_at), iso(r.last_received_at), addr(r)]
      : [section, r.name, r.imei, linkLabel(r), r.delivered, iso(r.first_delivered_at), iso(r.last_delivered_at), r.pending_now, addr(r),
        section === "main" ? "" : reason(r)]).map(q).join(",");
    const text = [head.join(","), ...main.map((r) => line("main", r)), ...other.map((r) => line(kind === "jimi" ? "not_pushed" : "not_delivered", r))].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = `${kind === "jimi" ? "tags-pushed-by-jimi" : "tags-delivering-to-wialon"}_${new Date(report.start * 1000).toISOString().slice(0, 10)}_${new Date(report.end * 1000).toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <div className="report-tools no-print">
        <Link href="/tags" className="back"><Icon name="chevron-left" />Tag registry</Link>
        <div className="report-switch">
          <Link href="/reports/jimi" className={kind === "jimi" ? "on" : ""}><Icon name="inbox" />Pushed by Jimi</Link>
          <Link href="/reports/wialon" className={kind === "wialon" ? "on" : ""}><Icon name="send" />Delivering to Wialon</Link>
        </div>
        <div className="report-period">
          <Seg label="Period" value={preset} onChange={(v) => { setPreset(v); if (v === "custom" && report) { setFrom(toLocalInput(report.start * 1000)); setTo(toLocalInput(report.end * 1000)); } }}
            options={[["24h", "24 h"], ["7d", "7 days"], ["30d", "30 days"], ["custom", "Custom"]]} />
          {preset === "custom" && (
            <span className="rf-dates">
              <input type="datetime-local" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
              <Icon name="arrow" />
              <input type="datetime-local" aria-label="To" value={to} min={from} max={toLocalInput(Date.now())} onChange={(e) => setTo(e.target.value)} />
            </span>
          )}
        </div>
        <div className="report-actions">
          <button className="btn" onClick={csv} disabled={!report}><Icon name="down" />CSV</button>
          <button className="btn btn-primary" onClick={() => window.print()} disabled={!report}><Icon name="printer" />Print / PDF</button>
        </div>
      </div>

      <article className="sheet">
        <header className="sheet-head">
          <div className="brand"><span className="brand-mark" aria-hidden="true" />Tag Bridge</div>
          <div className="sheet-meta">
            <span>Generated {report ? fmtFull(report.generated_at) : "…"}</span>
            <span>by {user.name || user.username}</span>
          </div>
        </header>
        <h1>{t.title}</h1>
        <p className="sheet-lead">{t.lead} <b>{report ? `${fmtFull(report.start)} → ${fmtFull(report.end)}` : "…"}</b></p>

        {error && <p className="crit-text">{error}</p>}
        {!report && !error && <p className="muted">Preparing the report…</p>}

        {report && (
          <>
            <div className="sheet-sum">
              <div><b>{fmtN(main.length)}</b><span>{kind === "jimi" ? "Tags pushed" : "Tags delivering"}</span></div>
              <div><b>{fmtN(total)}</b><span>{kind === "jimi" ? "positions received" : "positions delivered"}</span></div>
              {kind === "jimi"
                ? <div><b>{fmtN(ours)}</b><span>on the allowlist{main.length - ours ? ` · ${fmtN(main.length - ours)} not` : ""}</span></div>
                : <div><b>{fmtN(main.reduce((n, r) => n + r.pending_now, 0))}</b><span>positions still waiting</span></div>}
              <div className={other.length ? "warn" : ""}><b>{fmtN(other.length)}</b><span>{t.otherShort}</span></div>
            </div>

            {main.length === 0 ? <p className="muted sheet-empty">{t.empty}</p> : (
              <table className="sheet-table">
                <thead>
                  {kind === "jimi" ? (
                    <tr><th>#</th><th>Tag</th><th>Wialon</th><th className="num">Positions</th><th>First</th><th>Last</th><th>Last position</th></tr>
                  ) : (
                    <tr><th>#</th><th>Tag</th><th className="num">Delivered</th><th>First</th><th>Last</th><th className="num">Waiting</th><th>Last position</th></tr>
                  )}
                </thead>
                <tbody>
                  {main.map((r, i) => (
                    <tr key={r.imei}>
                      <td className="n">{i + 1}</td>
                      <td><b>{r.name}</b><span className="mono">{r.imei}</span></td>
                      {kind === "jimi" ? <>
                        <td>{linkLabel(r)}</td>
                        <td className="num"><b>{fmtN(r.received)}</b></td>
                        <td>{fmtFull(r.first_received_at)}</td>
                        <td>{fmtFull(r.last_received_at)}</td>
                      </> : <>
                        <td className="num"><b>{fmtN(r.delivered)}</b></td>
                        <td>{fmtFull(r.first_delivered_at)}</td>
                        <td>{fmtFull(r.last_delivered_at)}</td>
                        <td className="num">{fmtN(r.pending_now)}</td>
                      </>}
                      <td className="addr">{addr(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <h2>{t.other} <span className="count">{other.length}</span></h2>
            <p className="sheet-lead">{t.otherLead}</p>
            {other.length === 0 ? <p className="muted sheet-empty">None.</p> : (
              <table className="sheet-table">
                <thead>
                  {kind === "jimi"
                    ? <tr><th>#</th><th>Tag</th><th>Wialon</th><th>Last position ever received</th></tr>
                    : <tr><th>#</th><th>Tag</th><th className="num">Positions pushed</th><th>Reason</th></tr>}
                </thead>
                <tbody>
                  {other.map((r, i) => (
                    <tr key={r.imei}>
                      <td className="n">{i + 1}</td>
                      <td><b>{r.name}</b><span className="mono">{r.imei}</span></td>
                      {kind === "jimi" ? <>
                        <td>{linkLabel(r)}</td>
                        <td>{everReceived(r.imei) ? fmtFull(everReceived(r.imei)) : "Never"}</td>
                      </> : <>
                        <td className="num">{fmtN(r.received)}</td>
                        <td>{reason(r)}</td>
                      </>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <footer className="sheet-foot">Tag Bridge · Jimi → Wialon · {typeof window !== "undefined" ? window.location.host : ""}</footer>
          </>
        )}
      </article>
    </>
  );
}

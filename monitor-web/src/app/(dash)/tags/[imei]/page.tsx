"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ActivityFeed } from "@/components/ActivityFeed";
import { Icon } from "@/components/Icon";
import { LoadingState } from "@/components/Loading";
import { useOverview } from "@/components/OverviewProvider";
import { useSession } from "@/components/Session";
import { Card, CommPill, LinkPill, Pill, Seg, toast, useNow } from "@/components/ui";
import { bridge } from "@/lib/api";
import { ago, duration, fmtDateTime, fmtN } from "@/lib/format";
import { POINT } from "@/lib/status";
import type { Device, Position } from "@/lib/types";

const TagMap = dynamic(() => import("@/components/TagMap"), { ssr: false, loading: () => <div className="map map-loading" /> });

function Advice({ d, maxPendingDays }: { d: Device; maxPendingDays: number }) {
  if (!d.allowed) {
    return <div className="advice warn"><b>Not on the allowlist</b>Points from this IMEI are kept but never sent to Wialon. Add it below only if it is one of your Tags.</div>;
  }
  if (d.wialon.link === "not_linked") {
    return (
      <div className="advice crit">
        <b>Wialon does not know this Tag</b>
        Wialon refuses its login, so {fmtN(d.counts.pending)} point{d.counts.pending === 1 ? " is" : "s are"} waiting.
        In Wialon, open (or create) the unit for this Tag and set:
        <ol><li>Device type: <b>Wialon IPS</b></li><li>Unique ID: <code>{d.imei}</code></li><li>Password: empty</li></ol>
        Then press <i>Check Wialon link</i>: the waiting points are sent at once. Points not delivered within {maxPendingDays} days are dropped.
      </div>
    );
  }
  if (d.wialon.connection === "network_error") {
    return <div className="advice warn"><b>Wialon unreachable</b>The Wialon IPS server could not be reached for this Tag. The bridge retries by itself; points are kept.</div>;
  }
  if (d.communication.state !== "active") {
    const s = d.communication.last_received_at ? duration(Date.now() / 1000 - d.communication.last_received_at) : null;
    return <div className="advice warn"><b>{s ? `No data for ${s}` : "No data received yet"}</b>The Tag may be switched off or out of range of phones and gateways, or not linked to the Jimi account that pushes to this bridge.</div>;
  }
  if (d.wialon.link === "unknown") {
    return <div className="advice neutral"><b>Wialon link not checked yet</b>Press <i>Check Wialon link</i> to test it now.</div>;
  }
  return null;
}

export default function TagPage() {
  const { imei } = useParams<{ imei: string }>();
  const { data, refresh, tick } = useOverview();
  const { can } = useSession();
  const [hours, setHours] = useState(24);
  const [track, setTrack] = useState<Position[] | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useNow();

  useEffect(() => {
    let off = false;
    bridge<{ points: Position[] }>(`monitor/api/tags/${imei}/track?hours=${hours}`)
      .then((r) => { if (!off) setTrack(r.points); }).catch(() => {});
    return () => { off = true; };
  }, [imei, hours, tick]);

  if (!data) return <LoadingState />;
  const d = data.devices.find((x) => x.imei === imei);
  if (!d) {
    return <div className="state-box"><b>Unknown Tag</b><span className="muted">The bridge has never seen IMEI {imei}.</span><Link href="/tags">Back to the registry</Link></div>;
  }

  const run = async (name: string, fn: () => Promise<string>) => {
    setBusy(name);
    try { toast(await fn()); await refresh(); } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const checkLink = () => run("check", async () => {
    const r = await bridge<{ results: Record<string, string> }>("monitor/api/wialon/check", { method: "POST", body: { imeis: [imei] } });
    const v = r.results[imei];
    return v === "linked" ? "Wialon accepts this Tag" : v === "not_linked" ? "Wialon refuses this Tag: no Wialon IPS unit" : `Wialon: ${v}`;
  });
  const saveLabel = (e: React.FormEvent) => { e.preventDefault(); run("label", async () => {
    await bridge(`monitor/api/tags/${imei}/label`, { method: "PUT", body: { label: (label ?? d.label).trim() } });
    setLabel(null);
    return "Name saved";
  }); };
  const toggleAllow = () => {
    const msg = d.allowed
      ? `Stop sending ${d.name} (${imei}) to Wialon? Its points will be kept but not delivered.`
      : `Send ${d.name} (${imei}) to Wialon?\n\nOnly do this for your own Tags: Wialon logs devices in by unique ID across the whole hosting.`;
    if (!confirm(msg)) return;
    run("allow", async () => {
      await bridge(`bridge/allowed/${imei}`, { method: d.allowed ? "DELETE" : "POST" });
      return d.allowed ? "Removed from the allowlist" : "Added to the allowlist";
    });
  };

  const range = { 6: "6 hours", 24: "24 hours", 168: "7 days", 720: "30 days" }[hours as 6 | 24 | 168 | 720];
  const F = ({ k, children }: { k: string; children: React.ReactNode }) => <><dt>{k}</dt><dd>{children}</dd></>;
  const p = d.position;

  return (
    <>
      <div className="page-head">
        <div>
          <Link href="/tags" className="back"><Icon name="arrowLeft" />Tag registry</Link>
          <h1>{d.name}</h1>
          <div className="head-pills">
            <span className="mono muted">{d.imei}</span>
            <LinkPill link={d.wialon.link} />
            <CommPill state={d.communication.state} />
            {d.jimi.online != null && <Pill tone={d.jimi.online ? "good" : "neutral"}>{d.jimi.online ? "Online in Jimi" : "Offline in Jimi"}</Pill>}
          </div>
        </div>
        {d.allowed && can("operator") && <button className="btn btn-primary" disabled={!!busy} onClick={checkLink}><Icon name="link" />{busy === "check" ? "Checking…" : "Check Wialon link"}</button>}
      </div>

      <Advice d={d} maxPendingDays={data.max_pending_days} />

      <div className="grid-tag">
        <Card title="Track" sub={track ? `${fmtN(track.length)} stored point${track.length === 1 ? "" : "s"} in the last ${range}` : "Loading…"}
          actions={<Seg label="Track period" value={hours} onChange={setHours} options={[[6, "6 h"], [24, "24 h"], [168, "7 d"], [720, "30 d"]]} />}
          className="map-card">
          <TagMap devices={data.devices} focus={imei} track={track} />
          <div className="map-legend">
            {Object.values(POINT).map((s) => <span key={s.label}><i className="dot" style={{ background: s.color }} />{s.label}</span>)}
            <span><i className="line-key" />Path</span>
          </div>
        </Card>

        <div className="stack">
          <Card title="Wialon">
            <dl className="facts">
              <F k="Link"><LinkPill link={d.wialon.link} /></F>
              <F k="Last checked">{d.wialon.checked_at ? `${fmtDateTime(d.wialon.checked_at)} · ${ago(d.wialon.checked_at)}` : "never"}</F>
              <F k="Last accepted">{d.wialon.linked_at ? fmtDateTime(d.wialon.linked_at) : "never"}</F>
              {d.wialon.detail && <F k="Wialon answer"><code>{d.wialon.detail}</code></F>}
              <F k="Connection">{d.wialon.connection === "ok" ? "Logged in, delivering" : d.wialon.connection === "network_error" ? <span className="crit-text">Unreachable</span> : "Idle"}</F>
              <F k="Last delivered">{fmtDateTime(d.communication.last_sent_at)}</F>
            </dl>
          </Card>
          <Card title="Jimi">
            <dl className="facts">
              {d.jimi.seen_at ? <>
                <F k="Name in Jimi">{d.jimi.name || "—"}</F>
                <F k="Status">{d.jimi.online == null ? "—" : d.jimi.online ? "Online" : "Offline"}</F>
                {d.jimi.battery != null && <F k="Battery">{Math.round(d.jimi.battery)} %</F>}
                {d.jimi.expired && <F k="Subscription"><span className="crit-text">Expired</span></F>}
                <F k="Seen via the Jimi API">{ago(d.jimi.seen_at)}</F>
              </> : <F k="Jimi API">{data.jimi_api ? "Not listed in the Jimi account" : "No Jimi API credentials"}</F>}
              <F k="Last point received">{d.communication.last_received_at ? `${fmtDateTime(d.communication.last_received_at)} · ${ago(d.communication.last_received_at)}` : "never"}</F>
              {p && <F k="Last position"><code>{p.lat.toFixed(5)}, {p.lon.toFixed(5)}</code>{p.pos_type ? ` · ${p.pos_type}` : ""}</F>}
            </dl>
          </Card>
          <Card title="Points">
            <div className="d-stats">
              <div className="d-stat"><b>{fmtN(d.counts.received_24h)}</b><span>received · 24 h</span></div>
              <div className="d-stat"><b>{fmtN(d.counts.sent_24h)}</b><span>delivered · 24 h</span></div>
              <div className={`d-stat${d.counts.pending && d.wialon.link !== "linked" ? " warn" : ""}`}><b>{fmtN(d.counts.pending)}</b><span>waiting</span></div>
            </div>
            {(d.counts.rejected > 0 || d.counts.expired > 0) && (
              <p className="muted small pad">{fmtN(d.counts.rejected)} refused by Wialon · {fmtN(d.counts.expired)} expired</p>
            )}
          </Card>
          {can("operator") && <Card title="Controls">
            <div className="controls">
              <form className="inline-form" onSubmit={saveLabel}>
                <input aria-label="Name" maxLength={80} placeholder="Name, e.g. BA-CH 152635 BGFI"
                  value={label ?? d.label} onChange={(e) => setLabel(e.target.value)} />
                <button className="btn" type="submit" disabled={!!busy}>Save name</button>
              </form>
              <div className="inline-form between">
                <span className="muted">{d.allowed ? `On the allowlist${d.allowed_source ? ` (added by ${d.allowed_source})` : ""}` : "Not sent to Wialon"}</span>
                <button className={`btn${d.allowed ? " btn-danger" : ""}`} disabled={!!busy} onClick={toggleAllow}>{d.allowed ? "Remove from allowlist" : "Add to allowlist"}</button>
              </div>
            </div>
          </Card>}
        </div>
      </div>

      <Card title="Activity of this Tag" sub="Pushes that carried it, Wialon logins and deliveries, changes">
        <ActivityFeed devices={data.devices} imei={imei} limit={50} filters={false} compact />
      </Card>
    </>
  );
}

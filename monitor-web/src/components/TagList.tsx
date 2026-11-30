"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Icon } from "./Icon";
import { Dot, ImeiText, LinkPill, useNow } from "./ui";
import { ago, fmtN } from "@/lib/format";
import { TONE_COLOR, deviceTone, needsAttention } from "@/lib/status";
import type { Device } from "@/lib/types";

/** With `onPick`, a click shows the Tag's route on the same page (Ctrl/⌘-click still opens its page). */
export function TagList({ devices, selected, onPick }: { devices: Device[]; selected?: string | null; onPick?: (imei: string) => void }) {
  const [q, setQ] = useState("");
  const [f, setF] = useState("all");
  useNow();
  const list = useMemo(() => devices
    .filter((d) => {
      if (q && !`${d.name} ${d.imei} ${d.jimi.name ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
      if (f === "ours") return d.allowed;
      if (f === "problems") return needsAttention(d);
      if (f === "active") return d.communication.state === "active";
      return true;
    })
    .sort((a, b) => Number(b.allowed) - Number(a.allowed) ||
      (b.communication.last_received_at ?? 0) - (a.communication.last_received_at ?? 0)), [devices, q, f]);

  return (
    <div className="tag-list-wrap">
      <div className="toolbar">
        <input className="search" type="search" placeholder="Search name or IMEI" aria-label="Search Tags"
          value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter Tags" value={f} onChange={(e) => setF(e.target.value)}>
          <option value="all">All</option>
          <option value="ours">Our Tags</option>
          <option value="problems">Needs attention</option>
          <option value="active">Communicating</option>
        </select>
      </div>
      <ul className="tag-list">
        {list.map((d) => (
          <li key={d.imei}>
            <Link href={`/tags/${d.imei}`} className={`tag-row${selected === d.imei ? " sel" : ""}`}
              aria-current={selected === d.imei ? "true" : undefined}
              onClick={(e) => {
                if (!onPick || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                onPick(d.imei);
              }}>
              <Dot color={TONE_COLOR[deviceTone(d)]} />
              <div className="tag-main">
                <div className="tag-name">{d.name}</div>
                <ImeiText imei={d.imei} />
                {d.position?.address?.short && (
                  <div className="tag-addr" title={d.position.address.full ?? undefined}><Icon name="pin" />{d.position.address.short}</div>
                )}
                {(d.counts.received_24h > 0 || d.counts.pending > 0) && (
                  <div className="tag-meta">
                    {fmtN(d.counts.received_24h)} in · {fmtN(d.counts.sent_24h)} out · 24 h
                    {d.counts.pending > 0 && <span className="warn-text"> · {fmtN(d.counts.pending)} waiting</span>}
                  </div>
                )}
              </div>
              <div className="tag-right">
                <LinkPill link={d.wialon.link} />
                <span className={`tag-when${d.allowed && d.communication.state !== "active" ? " silent" : ""}`}>
                  {d.communication.last_received_at ? ago(d.communication.last_received_at) : "no data"}
                </span>
              </div>
            </Link>
          </li>
        ))}
        {!list.length && <li className="empty">No Tags match.</li>}
      </ul>
    </div>
  );
}

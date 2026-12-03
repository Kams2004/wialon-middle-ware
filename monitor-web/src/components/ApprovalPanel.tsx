"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useOverview } from "./OverviewProvider";
import { useSession } from "./Session";
import { Card, toast } from "./ui";
import { bridge } from "@/lib/api";
import { ago, fmtFull, fmtN } from "@/lib/format";

type Mode = "off" | "prefixes" | "all";
interface Rule { mode: Mode; prefixes: string[] }
interface Waiting {
  imei: string; jimi_name: string | null; first_received_at: number; last_received_at: number;
  points: number; pending: number; matches_rule: boolean;
}
interface Allowlist {
  rule: Rule;
  suggested_prefixes: Array<{ prefix: string; tags: number }>;
  waiting: Waiting[];
  ignored: Array<{ imei: string; added_at: number; by: string | null }>;
}

export function ruleText(r: Rule): string {
  if (r.mode === "all") return "every Tag Jimi pushes";
  if (r.mode === "prefixes") return `IMEIs starting with ${r.prefixes.join(", ")}`;
  return "off: approved by hand";
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal modal-wide" onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal-head"><h2>{title}</h2>
        <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button></div>
      {children}
    </dialog>
  );
}

function RuleEditor({ data, onSaved, onClose }: { data: Allowlist; onSaved: () => void; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>(data.rule.mode);
  const [prefixes, setPrefixes] = useState<string[]>(
    data.rule.prefixes.length ? data.rule.prefixes : data.suggested_prefixes.map((s) => s.prefix));
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const add = (p: string) => {
    const v = p.trim();
    if (!/^\d{6,14}$/.test(v)) { setError("An IMEI range is 6 to 14 digits, e.g. 990901807"); return; }
    setError("");
    if (!prefixes.includes(v)) setPrefixes([...prefixes, v]);
    setInput("");
  };
  const save = async () => {
    setBusy(true); setError("");
    try {
      const r = await bridge<{ approved: string[] }>("monitor/api/allowlist/rule", { method: "PUT", body: { mode, prefixes } });
      toast(r.approved.length ? `Saved · ${r.approved.length} waiting Tag(s) approved now` : "Automatic approval saved");
      onSaved();
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const covered = (w: Waiting) => mode === "all" || (mode === "prefixes" && prefixes.some((p) => w.imei.startsWith(p)));
  const willApprove = data.waiting.filter(covered).length;

  return (
    <div className="modal-body">
      <p className="muted">A Tag must be on the allowlist before its positions are sent to Wialon. Choose how new Tags pushed by Jimi get there.</p>
      <fieldset className="role-pick">
        <label className={`role-opt${mode === "off" ? " on" : ""}`}>
          <input type="radio" name="mode" checked={mode === "off"} onChange={() => setMode("off")} />
          <b>By hand</b><span>New Tags wait on this page until an operator approves them.</span>
        </label>
        <label className={`role-opt${mode === "prefixes" ? " on" : ""}`}>
          <input type="radio" name="mode" checked={mode === "prefixes"} onChange={() => setMode("prefixes")} />
          <b>Automatically, for our IMEI ranges <em className="rec">Recommended</em></b>
          <span>Tags whose IMEI starts with one of these ranges are approved as soon as Jimi pushes them. Others still wait here.</span>
        </label>
        {mode === "prefixes" && (
          <div className="prefix-box">
            <div className="chips">
              {prefixes.map((p) => (
                <span key={p} className="chip on">{p}…
                  <button aria-label={`Remove ${p}`} onClick={() => setPrefixes(prefixes.filter((x) => x !== p))}><Icon name="x" /></button>
                </span>
              ))}
              {!prefixes.length && <span className="muted small">No range yet</span>}
            </div>
            <div className="inline-form">
              <input placeholder="Add a range, e.g. 990901807" inputMode="numeric" value={input} onChange={(e) => setInput(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(input); } }} />
              <button type="button" className="btn" onClick={() => add(input)}>Add</button>
            </div>
            {data.suggested_prefixes.some((s) => !prefixes.includes(s.prefix)) && (
              <p className="small muted">Ranges of your current Tags:{" "}
                {data.suggested_prefixes.filter((s) => !prefixes.includes(s.prefix)).map((s) => (
                  <button key={s.prefix} className="link-btn" onClick={() => add(s.prefix)}>+ {s.prefix} ({s.tags} Tags)</button>
                ))}
              </p>
            )}
          </div>
        )}
        <label className={`role-opt${mode === "all" ? " on" : ""}`}>
          <input type="radio" name="mode" checked={mode === "all"} onChange={() => setMode("all")} />
          <b>Automatically, every Tag Jimi pushes</b>
          <span>No approval at all.</span>
        </label>
      </fieldset>
      {mode === "all" && (
        <div className="advice warn"><b>Only if you accept the risk</b>
          Jimi&apos;s push address needs no password, so anyone who learns it could push invented positions for any IMEI,
          and Wialon would put them on whichever unit has that IMEI, even another company&apos;s. IMEI ranges limit that to your own Tag batches.</div>
      )}
      {mode !== "off" && willApprove > 0 && (
        <p className="small"><Icon name="check" /> {willApprove} of the {data.waiting.length} Tag(s) waiting now will be approved when you save.</p>
      )}
      <p className="login-error" role="alert">{error}</p>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || (mode === "prefixes" && !prefixes.length)} onClick={save}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </div>
  );
}

/** New Tags pushed by Jimi that are not on the allowlist yet, and how they get approved. */
export function ApprovalPanel() {
  const { can } = useSession();
  const { refresh, tick } = useOverview();
  const [data, setData] = useState<Allowlist | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => bridge<Allowlist>("monitor/api/allowlist").then(setData).catch(() => {}), []);
  useEffect(() => { load(); }, [load, tick]);
  useEffect(() => { setSel((s) => new Set([...s].filter((i) => data?.waiting.some((w) => w.imei === i)))); }, [data]);

  if (!data) return null;
  const waiting = data.waiting;
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { toast(await fn()); setSel(new Set()); await Promise.all([load(), refresh()]); }
    catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const approve = (imeis: string[]) => act(async () => {
    const r = await bridge<{ approved: string[] }>("monitor/api/allowlist/approve", { method: "POST", body: { imeis } });
    return `${r.approved.length} Tag(s) approved: their positions are being sent to Wialon`;
  });
  const ignore = (imeis: string[]) => {
    if (!confirm(`Mark ${imeis.length} Tag(s) as not ours? Their positions are kept but never sent, and they are no longer proposed.`)) return;
    act(async () => {
      await bridge("monitor/api/allowlist/ignore", { method: "POST", body: { imeis } });
      return `${imeis.length} Tag(s) marked as not ours`;
    });
  };
  const restore = (imei: string) => act(async () => {
    await bridge(`monitor/api/allowlist/ignore/${imei}`, { method: "DELETE" });
    return "Proposed for approval again";
  });
  const all = waiting.length > 0 && sel.size === waiting.length;
  const toggle = (i: string) => setSel((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  const ruleBar = (
    <div className={`rule-bar mode-${data.rule.mode}`}>
      <Icon name={data.rule.mode === "off" ? "user" : "check"} />
      <span>Automatic approval: <b>{ruleText(data.rule)}</b></span>
      {can("admin") && <button className="btn btn-sm" onClick={() => setEditing(true)}>Change</button>}
    </div>
  );

  return (
    <>
      {waiting.length === 0 ? (
        <div className="approval-quiet">
          <Icon name="check" /><span>No new Tag waiting for approval.</span>
          {ruleBar}
        </div>
      ) : (
        <Card className="approval-card"
          title={<><span className="approval-dot" />{waiting.length} new Tag{waiting.length === 1 ? "" : "s"} pushed by Jimi, waiting for approval</>}
          sub="Their positions are kept, but nothing is sent to Wialon until they are on the allowlist."
          actions={ruleBar}>
          <div className="table-wrap">
            <table className="reg approval-table">
              <thead><tr>
                {can("operator") && <th className="check-col"><input type="checkbox" aria-label="Select all" checked={all}
                  onChange={() => setSel(all ? new Set() : new Set(waiting.map((w) => w.imei)))} /></th>}
                <th>IMEI</th><th>First pushed</th><th>Last pushed</th><th className="num">Positions waiting</th><th />
              </tr></thead>
              <tbody>
                {waiting.map((w) => (
                  <tr key={w.imei} className={sel.has(w.imei) ? "picked" : ""} onClick={() => can("operator") && toggle(w.imei)}>
                    {can("operator") && <td className="check-col"><input type="checkbox" aria-label={`Select ${w.imei}`} checked={sel.has(w.imei)}
                      onChange={() => toggle(w.imei)} onClick={(e) => e.stopPropagation()} /></td>}
                    <td><b className="mono">{w.imei}</b>{w.jimi_name && <span className="muted small"> · {w.jimi_name}</span>}
                      {w.matches_rule && <span className="type-tag in-range" title="Matches one of the automatic IMEI ranges">in range</span>}</td>
                    <td title={fmtFull(w.first_received_at)}>{ago(w.first_received_at)}</td>
                    <td title={fmtFull(w.last_received_at)}>{ago(w.last_received_at)}</td>
                    <td className="num">{fmtN(w.pending)}</td>
                    <td className="actions" onClick={(e) => e.stopPropagation()}>
                      {can("operator") && <button className="btn btn-sm" disabled={busy} onClick={() => approve([w.imei])}>Approve</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {can("operator") && (
            <div className="approval-actions">
              <button className="btn btn-primary" disabled={busy} onClick={() => approve(waiting.map((w) => w.imei))}>
                <Icon name="check" />Approve all {waiting.length}</button>
              <button className="btn" disabled={busy || !sel.size} onClick={() => approve([...sel])}>Approve selected{sel.size ? ` (${sel.size})` : ""}</button>
              <button className="btn btn-danger" disabled={busy || !sel.size} onClick={() => ignore([...sel])}>Not ours{sel.size ? ` (${sel.size})` : ""}</button>
              <span className="muted small">Only approve your own Tags: Wialon recognises Tags by IMEI across the whole hosting.</span>
            </div>
          )}
        </Card>
      )}
      {data.ignored.length > 0 && (
        <div className="ignored-bar">
          <button className="link-btn" onClick={() => setShowIgnored(!showIgnored)}>
            {showIgnored ? "Hide" : "Show"} the {data.ignored.length} Tag(s) marked as not ours</button>
          {showIgnored && (
            <ul>
              {data.ignored.map((g) => (
                <li key={g.imei}><span className="mono">{g.imei}</span><span className="muted small">{g.by ? `by ${g.by} · ` : ""}{ago(g.added_at)}</span>
                  {can("operator") && <button className="btn btn-sm btn-ghost" onClick={() => restore(g.imei)}>Propose again</button>}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {editing && (
        <Modal title="Automatic approval of new Tags" onClose={() => setEditing(false)}>
          <RuleEditor data={data} onSaved={() => { load(); refresh(); }} onClose={() => setEditing(false)} />
        </Modal>
      )}
    </>
  );
}

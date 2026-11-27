"use client";

import { useEffect, useState } from "react";
import { ROLE_INFO, useSession } from "@/components/Session";
import { PasswordInput } from "@/components/PasswordInput";
import { Card, Pill, toast } from "@/components/ui";
import { bridge } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import type { Role } from "@/lib/roles";

interface Me { username: string; name: string; role: Role; last_login_at: number | null; created_at: number; must_change: boolean }

export default function AccountPage() {
  const { user, reload } = useSession();
  const [me, setMe] = useState<Me | null>(null);
  const [f, setF] = useState({ current: "", new: "", confirm: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { bridge<Me>("monitor/api/me").then(setMe).catch(() => {}); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (f.new !== f.confirm) { setError("The two new passwords differ."); return; }
    setBusy(true);
    try {
      const r = await fetch("/api/auth/password", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current: f.current, new: f.new }),
      });
      if (!r.ok) {
        const d = (await r.json().catch(() => ({}))).detail;
        setError(typeof d === "string" ? d : Array.isArray(d) ? d[0]?.msg ?? `Error ${r.status}` : `Error ${r.status}`);
        return;
      }
      setF({ current: "", new: "", confirm: "" });
      toast("Password changed. Your other sessions were signed out.");
      await reload();            // the temporary-password warning goes away
      bridge<Me>("monitor/api/me").then(setMe).catch(() => {});
    } catch { setError("Could not reach the dashboard server."); } finally { setBusy(false); }
  };

  return (
    <>
      <div className="page-head"><div><h1>Your account</h1><p className="muted">Signed in as <b>{user.username}</b>.</p></div></div>
      {user.mustChange && (
        <div className="advice warn"><b>Choose your own password</b>You are signed in with a temporary password (the default one, or one an admin set). Change it below.</div>
      )}
      <div className="grid-2">
        <Card title="Profile">
          <dl className="facts">
            <dt>Name</dt><dd>{me?.name || user.name || "—"}</dd>
            <dt>Username</dt><dd className="mono">{user.username}</dd>
            <dt>Role</dt><dd><Pill tone="neutral">{ROLE_INFO[me?.role ?? user.role].label}</Pill> <span className="muted small">{ROLE_INFO[me?.role ?? user.role].help}</span></dd>
            <dt>Account created</dt><dd>{fmtDateTime(me?.created_at)}</dd>
            <dt>This sign-in</dt><dd>{fmtDateTime(me?.last_login_at)}</dd>
          </dl>
          <p className="pad muted small">Only an admin can change names and roles.</p>
        </Card>
        <Card title="Change password" sub="Signs you out on every other device.">
          <form className="controls" onSubmit={submit}>
            <label className="field"><span>Current password</span>
              <PasswordInput required autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
            <label className="field"><span>New password</span>
              <PasswordInput required minLength={8} autoComplete="new-password" value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} />
              <small className="muted">At least 8 characters.</small></label>
            <label className="field"><span>Repeat the new password</span>
              <PasswordInput required minLength={8} autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></label>
            <p className="login-error" role="alert">{error}</p>
            <div><button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Change password"}</button></div>
          </form>
        </Card>
      </div>
    </>
  );
}

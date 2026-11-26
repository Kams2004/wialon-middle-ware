"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { ROLE_INFO, useSession } from "@/components/Session";
import { Card, Pill, toast, useNow } from "@/components/ui";
import { bridge } from "@/lib/api";
import { ago, fmtDateTime } from "@/lib/format";
import type { Role } from "@/lib/roles";

interface Account {
  username: string;
  name: string;
  role: Role;
  active: boolean;
  must_change: boolean;
  created_at: number;
  created_by: string | null;
  updated_at: number;
  last_login_at: number | null;
}

const ROLES: Role[] = ["viewer", "operator", "admin"];

/** a readable random password: 3 groups of 4 letters/digits, no look-alikes */
function generatePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ23456789";
  const a = crypto.getRandomValues(new Uint32Array(12));
  const s = Array.from(a, (n) => chars[n % chars.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal-head"><h2>{title}</h2>
        <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button></div>
      {children}
    </dialog>
  );
}

function PasswordField({ value, onChange, label = "Password", autoFocus = false }:
  { value: string; onChange: (v: string) => void; label?: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <label className="field">
      <span>{label}</span>
      <div className="pw-row">
        <input type={show ? "text" : "password"} required minLength={8} autoComplete="new-password" autoFocus={autoFocus}
          value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn btn-ghost" onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        <button type="button" className="btn btn-ghost" onClick={() => { onChange(generatePassword()); setShow(true); }}>Generate</button>
      </div>
      <small className="muted">At least 8 characters. Pass it on safely; they can change it under Account.</small>
    </label>
  );
}

function NewUserForm({ onDone }: { onDone: (created?: Account) => void }) {
  const [f, setF] = useState({ username: "", name: "", role: "viewer" as Role, password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      onDone(await bridge<Account>("monitor/api/users", { method: "POST", body: f }));
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="modal-body" onSubmit={submit}>
      <div className="form-2">
        <label className="field"><span>Username</span>
          <input required autoFocus pattern="[a-z0-9][a-z0-9._\-]{1,31}" title="2-32 lowercase letters, digits, '.', '_' or '-'"
            autoComplete="off" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.toLowerCase().trim() })} />
        </label>
        <label className="field"><span>Full name <small className="muted">(optional)</small></span>
          <input maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
      </div>
      <fieldset className="role-pick">
        <legend>Role</legend>
        {ROLES.map((r) => (
          <label key={r} className={`role-opt${f.role === r ? " on" : ""}`}>
            <input type="radio" name="role" value={r} checked={f.role === r} onChange={() => setF({ ...f, role: r })} />
            <b>{ROLE_INFO[r].label}</b><span>{ROLE_INFO[r].help}</span>
          </label>
        ))}
      </fieldset>
      <PasswordField value={f.password} onChange={(password) => setF({ ...f, password })} />
      <p className="login-error" role="alert">{error}</p>
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={() => onDone()}>Cancel</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Creating…" : "Create account"}</button>
      </div>
    </form>
  );
}

function ResetForm({ account, onDone }: { account: Account; onDone: (ok?: boolean) => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      await bridge(`monitor/api/users/${account.username}`, { method: "PATCH", body: { password } });
      onDone(true);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="modal-body" onSubmit={submit}>
      <p className="muted">Sets a new password for <b>{account.name || account.username}</b> and signs them out everywhere.
        They will be asked to change it after signing in.</p>
      <PasswordField value={password} onChange={setPassword} label="New password" autoFocus />
      <p className="login-error" role="alert">{error}</p>
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={() => onDone()}>Cancel</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Set password"}</button>
      </div>
    </form>
  );
}

export default function UsersPage() {
  const { user, can } = useSession();
  const now = useNow();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState("");
  const [modal, setModal] = useState<{ kind: "new" } | { kind: "reset"; account: Account } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAccounts((await bridge<{ users: Account[] }>("monitor/api/users")).users);
      setError("");
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { if (can("admin")) load(); }, [can, load]);

  if (!can("admin")) {
    return <Card title="Users"><p className="pad muted">Only admins can manage accounts.</p></Card>;
  }

  const change = async (a: Account, body: Partial<Account>, msg: string) => {
    setBusy(a.username);
    try {
      await bridge(`monitor/api/users/${a.username}`, { method: "PATCH", body });
      toast(msg);
      await load();
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const remove = async (a: Account) => {
    if (!confirm(`Delete the account ${a.username}? They will be signed out and cannot sign in again.`)) return;
    setBusy(a.username);
    try {
      await bridge(`monitor/api/users/${a.username}`, { method: "DELETE" });
      toast(`Deleted ${a.username}`);
      await load();
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };

  const counts = ROLES.map((r) => [r, accounts?.filter((a) => a.role === r && a.active).length ?? 0] as const);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Users</h1>
          <p className="muted">Who can sign in to this dashboard and what they may do. Every sign-in and change is in the Activity log.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setModal({ kind: "new" })}><Icon name="plus" />Add user</button>
      </div>

      <div className="roles-row">
        {counts.map(([r, n]) => (
          <div key={r} className="role-card">
            <span className={`role-badge ${r}`}><Icon name={r === "admin" ? "shield" : r === "operator" ? "key" : "user"} /></span>
            <div><b>{n} {ROLE_INFO[r].label}{n === 1 ? "" : "s"}</b><span>{ROLE_INFO[r].help}</span></div>
          </div>
        ))}
      </div>

      <Card>
        {error && <p className="pad crit-text">{error}</p>}
        {!accounts && !error && <p className="pad muted">Loading…</p>}
        {accounts && (
          <div className="table-wrap">
            <table className="reg users">
              <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Created</th><th className="actions" /></tr></thead>
              <tbody>
                {accounts.map((a) => {
                  const self = a.username === user.username;
                  return (
                    <tr key={a.username} className={a.active ? "" : "inactive"}>
                      <td>
                        <div className="cell-user">
                          <span className={`avatar ${a.role}`} aria-hidden="true">{(a.name || a.username).slice(0, 1).toUpperCase()}</span>
                          <div className="cell-stack">
                            <b>{a.name || a.username}{self && <span className="you">you</span>}</b>
                            <span className="muted small mono">{a.username}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        {self ? <Pill tone="neutral">{ROLE_INFO[a.role].label}</Pill> : (
                          <select aria-label={`Role of ${a.username}`} value={a.role} disabled={busy === a.username}
                            onChange={(e) => change(a, { role: e.target.value as Role }, `${a.username} is now ${ROLE_INFO[e.target.value as Role].label}`)}>
                            {ROLES.map((r) => <option key={r} value={r}>{ROLE_INFO[r].label}</option>)}
                          </select>
                        )}
                      </td>
                      <td>
                        <div className="cell-stack">
                          {a.active ? <Pill tone="good" icon="check">Active</Pill> : <Pill tone="neutral" icon="ban">Disabled</Pill>}
                          {a.must_change && a.active && <span className="muted small">Temporary password</span>}
                        </div>
                      </td>
                      <td title={a.last_login_at ? fmtDateTime(a.last_login_at) : undefined}>{ago(a.last_login_at, now)}</td>
                      <td><span title={fmtDateTime(a.created_at)}>{ago(a.created_at, now)}</span>
                        {a.created_by && <span className="muted small"> · by {a.created_by}</span>}</td>
                      <td className="actions">
                        <div className="row-actions">
                          <button className="btn btn-ghost" onClick={() => setModal({ kind: "reset", account: a })}><Icon name="key" />Reset password</button>
                          {!self && (a.active
                            ? <button className="btn btn-ghost" disabled={busy === a.username} onClick={() => change(a, { active: false }, `${a.username} is disabled and signed out`)}>Disable</button>
                            : <button className="btn btn-ghost" disabled={busy === a.username} onClick={() => change(a, { active: true }, `${a.username} can sign in again`)}>Enable</button>)}
                          {!self && <button className="icon-btn danger" title={`Delete ${a.username}`} aria-label={`Delete ${a.username}`}
                            disabled={busy === a.username} onClick={() => remove(a)}><Icon name="trash" /></button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {modal?.kind === "new" && (
        <Modal title="Add user" onClose={() => setModal(null)}>
          <NewUserForm onDone={(created) => {
            setModal(null);
            if (created) { toast(`Created ${created.username} (${ROLE_INFO[created.role].label})`); load(); }
          }} />
        </Modal>
      )}
      {modal?.kind === "reset" && (
        <Modal title="Reset password" onClose={() => setModal(null)}>
          <ResetForm account={modal.account} onDone={(ok) => {
            setModal(null);
            if (ok) { toast(`New password set for ${modal.account.username}`); load(); }
          }} />
        </Modal>
      )}
    </>
  );
}

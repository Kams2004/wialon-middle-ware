"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/Icon";
import { LoginScene } from "@/components/LoginScene";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
      });
      if (!r.ok) {
        setError((await r.json().catch(() => ({}))).detail ?? `Error ${r.status}`);
        setShake((n) => n + 1);
        return;
      }
      const { mustChange } = await r.json();
      const next = params.get("next");
      router.replace(mustChange ? "/account" : next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch {
      setError("Could not reach the dashboard server.");
      setShake((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const capsCheck = (e: React.KeyboardEvent) => setCaps(e.getModifierState?.("CapsLock") ?? false);

  return (
    <form className="signin" onSubmit={submit}>
      <div className="brand brand-lg"><span className="brand-mark" aria-hidden="true" />Tag Bridge</div>

      <div className="signin-head">
        <span className="eyebrow"><span className="eyebrow-dot" />Monitoring</span>
        <h1>Welcome back</h1>
        <p className="muted">Sign in with the account your administrator gave you.</p>
      </div>

      <label className="ifield">
        <span className="ifield-label">Username</span>
        <span className="ifield-box">
          <Icon name="user" />
          <input required autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false}
            placeholder="e.g. admin" value={username} onChange={(e) => setUsername(e.target.value)} />
        </span>
      </label>

      <label className="ifield">
        <span className="ifield-label">Password</span>
        <span className="ifield-box">
          <Icon name="lock" />
          <input type={show ? "text" : "password"} required autoComplete="current-password" placeholder="Your password"
            value={password} onChange={(e) => setPassword(e.target.value)} onKeyUp={capsCheck} onKeyDown={capsCheck} />
          <button type="button" className="ifield-eye" onClick={() => setShow(!show)} aria-pressed={show}
            aria-label={show ? "Hide password" : "Show password"} title={show ? "Hide password" : "Show password"}>
            <Icon name={show ? "eye-off" : "eye"} />
          </button>
        </span>
        {caps && <span className="caps"><Icon name="alert" />Caps Lock is on</span>}
      </label>

      {error && <p key={shake} className="signin-error" role="alert"><Icon name="alert" />{error}</p>}

      <button className="btn btn-primary signin-btn" type="submit" disabled={busy}>
        {busy ? <><span className="spinner" aria-hidden="true" />Signing in…</> : <>Sign in<Icon name="arrow" /></>}
      </button>

      <p className="signin-foot muted">
        <Icon name="shield" />Encrypted connection. Forgot your password? Ask an administrator to reset it.
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="login">
      <aside className="login-art">
        <LoginScene />
        <div className="login-art-text">
          <span className="eyebrow light"><span className="eyebrow-dot" />Jimi → Wialon</span>
          <h2>Every Tag.<br />Every point.<br /><em>Delivered.</em></h2>
          <p>The live bridge between your Jimi trackers and Wialon, watched around the clock.</p>
        </div>
      </aside>
      <section className="login-side">
        <Suspense><LoginForm /></Suspense>
      </section>
    </main>
  );
}

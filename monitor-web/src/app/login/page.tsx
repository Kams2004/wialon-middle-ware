"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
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
        return;
      }
      const { mustChange } = await r.json();
      const next = params.get("next");
      router.replace(mustChange ? "/account" : next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch {
      setError("Could not reach the dashboard server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="login-card" onSubmit={submit}>
      <div className="brand brand-lg"><span className="brand-mark" aria-hidden="true" />Tag Bridge</div>
      <h1>Monitoring</h1>
      <p className="muted">Jimi → Wialon bridge for your Tags.</p>
      <label className="field">
        <span>Username</span>
        <input required autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} value={username}
          onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label className="field">
        <span>Password</span>
        <input type="password" required autoComplete="current-password" value={password}
          onChange={(e) => setPassword(e.target.value)} />
      </label>
      <p className="login-error" role="alert">{error}</p>
      <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form>
  );
}

export default function LoginPage() {
  return <main className="login"><Suspense><LoginForm /></Suspense></main>;
}

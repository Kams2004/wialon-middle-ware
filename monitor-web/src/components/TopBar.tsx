"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { useOverview } from "./OverviewProvider";
import { ROLE_INFO, useSession } from "./Session";
import { duration, toMs } from "@/lib/format";
import type { Overview } from "@/lib/types";

export function health(o: Overview): { tone: "good" | "warn" | "crit"; text: string } {
  const t = o.totals;
  const lastData = Math.max(0, ...o.devices.map((d) => d.communication.last_received_at ?? 0));
  const silentFor = lastData ? Date.now() / 1000 - lastData : null;
  if (o.liveness_problem) return { tone: "crit", text: `Bridge problem: ${o.liveness_problem}` };
  if (o.polling_active && o.last_poll_error) return { tone: "crit", text: "Jimi API polling is failing" };
  if (silentFor != null && silentFor > 6 * 3600) return { tone: "crit", text: `No data from Jimi for ${duration(silentFor)}` };
  if (t.not_linked) return { tone: "warn", text: `Running · ${t.not_linked} Tag${t.not_linked === 1 ? "" : "s"} not in Wialon` };
  if (t.errors_24h) return { tone: "warn", text: `Running · ${t.errors_24h} error${t.errors_24h === 1 ? "" : "s"} in 24 h` };
  return { tone: "good", text: "All systems normal" };
}

const NAV = [["/", "Overview", "map"], ["/tags", "Tags", "list"], ["/activity", "Activity", "activity"]] as const;
const ADMIN_NAV = [["/users", "Users", "users"]] as const;

export function TopBar() {
  const { data, error, refresh, updatedAt } = useOverview();
  const path = usePathname();
  const router = useRouter();
  const { user, can } = useSession();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [spin, setSpin] = useState(false);

  useEffect(() => {
    const saved = document.documentElement.dataset.theme as "light" | "dark" | undefined;
    setTheme(saved ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("monitor.theme", next);
    setTheme(next);
    window.dispatchEvent(new Event("themechange"));
  };

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  };

  const h = data ? health(data) : null;
  const up = data?.started_at ? duration((Date.now() - (toMs(data.started_at) ?? Date.now())) / 1000) : "—";
  const stale = !!error && (!updatedAt || Date.now() - updatedAt > 60_000);

  return (
    <header className="topbar">
      <Link href="/" className="brand"><span className="brand-mark" aria-hidden="true" />Tag Bridge</Link>
      <nav className="nav" aria-label="Sections">
        {[...NAV, ...(can("admin") ? ADMIN_NAV : [])].map(([href, label, icon]) => {
          const on = href === "/" ? path === "/" : path.startsWith(href);
          return <Link key={href} href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}><Icon name={icon} />{label}</Link>;
        })}
      </nav>
      {h && <div className={`health ${h.tone}`} role="status"><Icon name={h.tone === "good" ? "check" : "alert"} /><span>{h.text}</span></div>}
      {data && (
        <div className="topbar-meta">
          <span>Mode <b>{data.mode}</b></span>
          <span>Up <b>{up}</b></span>
        </div>
      )}
      <div className="topbar-actions">
        <span className={`live${stale ? " stale" : ""}`} title={error ?? "Refreshes every 15 seconds"}>
          <span className="live-dot" /><span className="live-text">{stale ? "Offline" : "Live"}</span>
        </span>
        <button className={`icon-btn${spin ? " spin" : ""}`} title="Refresh now" aria-label="Refresh now"
          onClick={async () => { setSpin(true); await refresh(); setTimeout(() => setSpin(false), 500); }}>
          <Icon name="refresh" /></button>
        <button className="icon-btn" title="Switch light / dark" aria-label="Switch light or dark theme" onClick={toggleTheme}>
          <Icon name={theme === "dark" ? "sun" : "moon"} /></button>
        <Link href="/account" className={`user-chip${path === "/account" ? " on" : ""}`} title="Your account">
          <span className={`avatar ${user.role}`} aria-hidden="true">{(user.name || user.username).slice(0, 1).toUpperCase()}</span>
          <span className="user-chip-text"><b>{user.name || user.username}</b><small>{ROLE_INFO[user.role].label}</small></span>
        </Link>
        <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={logout}><Icon name="logout" /></button>
      </div>
      {user.mustChange && path !== "/account" && (
        <Link href="/account" className="pw-banner" role="alert">
          <Icon name="key" />You are using a temporary password. Change it now.
        </Link>
      )}
    </header>
  );
}

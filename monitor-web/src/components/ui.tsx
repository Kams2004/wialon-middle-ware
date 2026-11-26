"use client";

import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { COMM, LINK, type Tone } from "@/lib/status";
import type { Comm, Link } from "@/lib/types";

export function Pill({ tone, icon, children, title }: { tone: Tone; icon?: string; children: React.ReactNode; title?: string }) {
  return <span className={`pill ${tone}`} title={title}>{icon && <Icon name={icon} />}{children}</span>;
}

export const LinkPill = ({ link }: { link: Link }) =>
  <Pill tone={LINK[link].tone} icon={LINK[link].icon} title={LINK[link].help}>{LINK[link].label}</Pill>;

export const CommPill = ({ state }: { state: Comm }) =>
  <Pill tone={COMM[state].tone} icon={COMM[state].icon}>{COMM[state].label}</Pill>;

export function Dot({ color, title }: { color: string; title?: string }) {
  return <i className="dot" style={{ background: color }} title={title} />;
}

export function Seg<T extends string | number>({ value, options, onChange, label }:
  { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={String(v)} className={v === value ? "on" : ""} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

export function Card({ title, sub, actions, children, className = "" }:
  { title?: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <div>{title && <h2>{title}</h2>}{sub && <p className="card-sub">{sub}</p>}</div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** re-render every `ms` so relative times ("3 min ago") stay current */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

export function ImeiText({ imei }: { imei: string }) {
  return <span className="mono imei">{imei.slice(0, -6)}<b>{imei.slice(-6)}</b></span>;
}

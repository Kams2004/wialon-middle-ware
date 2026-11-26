import type { Comm, Device, Link, Position } from "./types";

export type Tone = "good" | "warn" | "serious" | "crit" | "neutral";

export const LINK: Record<Link, { label: string; tone: Tone; icon: string; help: string }> = {
  linked:      { label: "Linked to Wialon", tone: "good",    icon: "check", help: "Wialon has a Wialon IPS unit with this IMEI and accepts its data." },
  not_linked:  { label: "Not in Wialon",    tone: "crit",    icon: "x",     help: "Wialon refuses the login: no Wialon IPS unit has this IMEI as unique ID." },
  unknown:     { label: "Not checked",      tone: "neutral", icon: "clock", help: "Not tested against Wialon yet." },
  not_allowed: { label: "Not allowed",      tone: "neutral", icon: "ban",   help: "Not on the allowlist: its points are kept but never sent." },
};

export const COMM: Record<Comm, { label: string; tone: Tone; icon: string }> = {
  active: { label: "Communicating", tone: "good",    icon: "pulse" },
  silent: { label: "Silent",        tone: "warn",    icon: "clock" },
  never:  { label: "No data yet",   tone: "neutral", icon: "clock" },
};

export const POINT: Record<Position["status"], { label: string; color: string }> = {
  sent:     { label: "Delivered",         color: "var(--good)" },
  pending:  { label: "Waiting",           color: "var(--warn)" },
  rejected: { label: "Refused by Wialon", color: "var(--crit)" },
  expired:  { label: "Expired",           color: "var(--neutral)" },
};

export const TONE_COLOR: Record<Tone, string> = {
  good: "var(--good)", warn: "var(--warn)", serious: "var(--serious)", crit: "var(--crit)", neutral: "var(--neutral)",
};

/** The one colour that sums a Tag up on maps and lists. */
export function deviceTone(d: Device): Tone {
  if (d.wialon.connection === "network_error") return "serious";
  return LINK[d.wialon.link].tone;
}

export function needsAttention(d: Device): boolean {
  return d.allowed && (d.wialon.link !== "linked" || d.communication.state !== "active" ||
    d.wialon.connection === "network_error");
}

export const KIND_LABEL: Record<string, string> = {
  webhook: "Jimi push", poll: "Jimi API", wialon: "Wialon", system: "System", admin: "Change", access: "Access",
};

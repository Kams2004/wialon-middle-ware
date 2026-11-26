export const fmtN = (n: number | null | undefined) => (n ?? 0).toLocaleString();

/** seconds (number) or ISO string -> epoch ms */
export function toMs(v: number | string | null | undefined): number | null {
  if (v == null) return null;
  const ms = typeof v === "number" ? v * 1000 : Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

export function ago(v: number | string | null | undefined, now = Date.now()): string {
  const ms = toMs(v);
  if (ms == null) return "never";
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function duration(sec: number): string {
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}

export const fmtTime = (v: number | string | null | undefined) => {
  const ms = toMs(v);
  return ms == null ? "—" : new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

export const fmtDateTime = (v: number | string | null | undefined) => {
  const ms = toMs(v);
  return ms == null ? "—" : new Date(ms).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

export function dayLabel(ms: number): string {
  const d = new Date(ms), today = new Date(), y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${fmtN(n)} ${n === 1 ? one : many}`;

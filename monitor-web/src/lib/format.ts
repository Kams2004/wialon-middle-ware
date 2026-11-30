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

/** a length of time in seconds, compact: "45 s", "7.2 min", "1 h 12 min", "2 d 3 h" */
export function span(sec: number | null | undefined): string {
  if (sec == null) return "—";
  const s = Math.max(0, sec);
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) { const m = s / 60; return `${m < 10 ? m.toFixed(1).replace(/\.0$/, "") : Math.round(m)} min`; }
  if (s < 86400) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return m ? `${h} h ${m} min` : `${h} h`; }
  const d = Math.floor(s / 86400), h = Math.round((s % 86400) / 3600);
  return h ? `${d} d ${h} h` : `${d} d`;
}

export const fmtFull = (v: number | null | undefined) => {
  const ms = toMs(v);
  return ms == null ? "—" : new Date(ms).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
};

/** a Date as the value of an <input type="datetime-local"> (local time) */
export const toLocalInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

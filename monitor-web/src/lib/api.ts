"use client";

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

/** Call the bridge through the dashboard's server-side proxy (the API key stays on the server). */
export async function bridge<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`/api/bridge/${path}`, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  if (r.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    throw new ApiError("not signed in", 401);
  }
  if (!r.ok) {
    let detail = `HTTP ${r.status}`;
    try {
      const d = (await r.json()).detail;
      if (typeof d === "string") detail = d;
    } catch { /* not JSON */ }
    throw new ApiError(detail, r.status);
  }
  return r.json() as Promise<T>;
}

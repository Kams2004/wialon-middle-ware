// Signed, expiring session cookie (HMAC-SHA256 via Web Crypto: works in Proxy and routes).
// It names the account and its session version; the bridge checks that version on every
// request, so a password reset or a disabled account ends the session at once.
export const SESSION_COOKIE = "tb_session";
export const SESSION_DAYS = 7;

import { ROLE_RANK, type Role, type SessionUser } from "./roles";
export { ROLE_RANK, type Role, type SessionUser };

const enc = new TextEncoder();

function secret(): string {
  const s = process.env.MONITOR_SESSION_SECRET ?? "";
  if (s.length < 16) throw new Error("MONITOR_SESSION_SECRET must be set (at least 16 characters)");
  return s;
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const b64 = (s: string) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => new TextDecoder().decode(
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

/** The bridge's account record → what the cookie keeps. */
export function sessionUser(u: { username: string; name?: string; role: Role; session_version: number;
  must_change?: boolean }): SessionUser {
  return { username: u.username, name: u.name ?? "", role: u.role, version: u.session_version,
    mustChange: !!u.must_change };
}

export async function createSession(user: SessionUser): Promise<{ value: string; maxAge: number }> {
  const maxAge = SESSION_DAYS * 86400;
  const exp = Math.floor(Date.now() / 1000) + maxAge;
  const body = b64(JSON.stringify({ ...user, exp }));
  return { value: `v2.${body}.${await hmac(`v2.${body}`)}`, maxAge };
}

export async function verifySession(value: string | undefined): Promise<SessionUser | null> {
  if (!value) return null;
  const [ver, body, sig] = value.split(".");
  if (ver !== "v2" || !body || !sig) return null;
  try {
    if (!sameString(sig, await hmac(`v2.${body}`))) return null;
    const { exp, ...user } = JSON.parse(unb64(body));
    if (typeof exp !== "number" || exp < Date.now() / 1000 || !(user.role in ROLE_RANK)) return null;
    return user as SessionUser;
  } catch {
    return null;
  }
}

export function cookieOptions(req: { headers: Headers; nextUrl: URL }, maxAge: number) {
  return {
    httpOnly: true, sameSite: "lax" as const, path: "/", maxAge,
    secure: req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:",
  };
}

/** Headers for a bridge call made on behalf of `user` (or of nobody, for sign-in). */
export function bridgeHeaders(user: SessionUser | null, json = false): Record<string, string> {
  return {
    "X-API-Key": process.env.BRIDGE_API_KEY ?? "",
    ...(user ? { "X-Monitor-User": user.username, "X-Monitor-Session": String(user.version) } : {}),
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

export const bridgeBase = () => (process.env.BRIDGE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

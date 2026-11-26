import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, bridgeBase, bridgeHeaders, cookieOptions, createSession, sessionUser } from "@/lib/session";

// simple brute-force brake: 5 failures per address per 15 minutes
const failures = new Map<string, { n: number; until: number }>();
const WINDOW_MS = 15 * 60 * 1000;

// Apache appends the real client address last; earlier entries come from the visitor and can be faked
function clientAddress(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() || "local";
}

export async function POST(req: NextRequest) {
  const ip = clientAddress(req);
  const f = failures.get(ip);
  if (f && f.n >= 5 && f.until > Date.now()) {
    return NextResponse.json({ detail: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  if (!process.env.MONITOR_SESSION_SECRET) {
    return NextResponse.json({ detail: "MONITOR_SESSION_SECRET is not set on the server." }, { status: 503 });
  }
  let username = "", password = "";
  try {
    const b = await req.json();
    username = String(b.username ?? "");
    password = String(b.password ?? "");
  } catch { /* empty body */ }

  let r: Response;
  try {
    r = await fetch(`${bridgeBase()}/monitor/api/auth/login`, {
      method: "POST", headers: bridgeHeaders(null, true), body: JSON.stringify({ username, password }),
      cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return NextResponse.json({ detail: `The bridge is not reachable (${(e as Error).message})` }, { status: 502 });
  }
  if (r.status === 429) {
    return NextResponse.json({ detail: "Too many failed sign-ins for this account. Try again in 15 minutes." }, { status: 429 });
  }
  if (r.status === 401 || r.status === 422) {
    const cur = f && f.until > Date.now() ? f : { n: 0, until: Date.now() + WINDOW_MS };
    failures.set(ip, { n: cur.n + 1, until: cur.until });
    await new Promise((res) => setTimeout(res, 400));
    return NextResponse.json({ detail: "Wrong username or password, or the account is disabled." }, { status: 401 });
  }
  if (!r.ok) {
    return NextResponse.json({ detail: `The bridge refused the sign-in (HTTP ${r.status})` }, { status: 502 });
  }
  failures.delete(ip);
  const user = sessionUser(await r.json());
  const { value, maxAge } = await createSession(user);
  const res = NextResponse.json({ ok: true, mustChange: user.mustChange });
  res.cookies.set(SESSION_COOKIE, value, cookieOptions(req, maxAge));
  return res;
}

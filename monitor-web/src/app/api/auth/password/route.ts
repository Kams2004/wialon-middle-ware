import { NextResponse, type NextRequest } from "next/server";
import {
  SESSION_COOKIE, bridgeBase, bridgeHeaders, cookieOptions, createSession, sessionUser, verifySession,
} from "@/lib/session";

// Change your own password. The bridge ends every session of the account, so this one
// gets a fresh cookie with the new session version.
export async function PUT(req: NextRequest) {
  const user = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.json({ detail: "not signed in" }, { status: 401 });
  let r: Response;
  try {
    r = await fetch(`${bridgeBase()}/monitor/api/me/password`, {
      method: "PUT", headers: bridgeHeaders(user, true), body: await req.text(),
      cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return NextResponse.json({ detail: `The bridge is not reachable (${(e as Error).message})` }, { status: 502 });
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) return NextResponse.json(body, { status: r.status });
  const { value, maxAge } = await createSession(sessionUser(body));
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, value, cookieOptions(req, maxAge));
  return res;
}

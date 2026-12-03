import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, bridgeBase, bridgeHeaders, verifySession } from "@/lib/session";

export const dynamic = "force-dynamic";

// Only these bridge endpoints can be reached from the dashboard. The bridge itself
// checks the signed-in account's role on every one of them.
const IMEI = "\\d{5,20}";
const USER = "[a-z0-9][a-z0-9._-]{1,31}";
const ALLOWED: Array<[string, RegExp]> = [
  ["GET", /^monitor\/api\/(overview|events|throughput|wialon\/units|me|users|report|allowlist)$/],
  ["PUT", /^monitor\/api\/allowlist\/rule$/],
  ["POST", /^monitor\/api\/allowlist\/(approve|ignore)$/],
  ["DELETE", new RegExp(`^monitor/api/allowlist/ignore/${IMEI}$`)],
  ["GET", new RegExp(`^monitor/api/tags/${IMEI}(/track|/history)?$`)],
  ["PUT", new RegExp(`^monitor/api/tags/${IMEI}/label$`)],
  ["POST", /^monitor\/api\/(wialon\/check|reconcile|users|places)$/],
  ["PATCH", new RegExp(`^monitor/api/users/${USER}$`)],
  ["DELETE", new RegExp(`^monitor/api/users/${USER}$`)],
  ["POST", new RegExp(`^bridge/allowed/${IMEI}$`)],
  ["DELETE", new RegExp(`^bridge/allowed/${IMEI}$`)],
  ["POST", /^bridge\/(polling\/resume|poll)$/],
];

async function forward(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const user = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.json({ detail: "not signed in" }, { status: 401 });
  const path = (await ctx.params).path.join("/");
  if (!ALLOWED.some(([m, re]) => m === req.method && re.test(path))) {
    return NextResponse.json({ detail: "not allowed" }, { status: 404 });
  }
  const body = req.method === "GET" || req.method === "DELETE" ? undefined : await req.text();
  try {
    const r = await fetch(`${bridgeBase()}/${path}${req.nextUrl.search}`, {
      method: req.method,
      headers: bridgeHeaders(user, !!body),
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(90_000),
    });
    const res = new NextResponse(await r.text(), {
      status: r.status,
      headers: { "Content-Type": r.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" },
    });
    // the bridge ended this session (password reset, account disabled or deleted)
    if (r.status === 401) res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    return res;
  } catch (e) {
    return NextResponse.json({ detail: `The bridge is not reachable (${(e as Error).message})` }, { status: 502 });
  }
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };

import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

export const dynamic = "force-dynamic";

// Only these bridge endpoints can be reached from the dashboard.
const IMEI = "\\d{5,20}";
const ALLOWED: Array<[string, RegExp]> = [
  ["GET", /^monitor\/api\/(overview|events|throughput|wialon\/units)$/],
  ["GET", new RegExp(`^monitor/api/tags/${IMEI}(/track)?$`)],
  ["PUT", new RegExp(`^monitor/api/tags/${IMEI}/label$`)],
  ["POST", /^monitor\/api\/(wialon\/check|reconcile)$/],
  ["POST", new RegExp(`^bridge/allowed/${IMEI}$`)],
  ["DELETE", new RegExp(`^bridge/allowed/${IMEI}$`)],
  ["POST", /^bridge\/(polling\/resume|poll)$/],
];

async function forward(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  if (!(await verifySession(req.cookies.get(SESSION_COOKIE)?.value))) {
    return NextResponse.json({ detail: "not signed in" }, { status: 401 });
  }
  const path = (await ctx.params).path.join("/");
  if (!ALLOWED.some(([m, re]) => m === req.method && re.test(path))) {
    return NextResponse.json({ detail: "not allowed" }, { status: 404 });
  }
  const base = (process.env.BRIDGE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
  const body = req.method === "GET" || req.method === "DELETE" ? undefined : await req.text();
  try {
    const r = await fetch(`${base}/${path}${req.nextUrl.search}`, {
      method: req.method,
      headers: {
        "X-API-Key": process.env.BRIDGE_API_KEY ?? "",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(90_000),
    });
    return new NextResponse(await r.text(), {
      status: r.status,
      headers: { "Content-Type": r.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" },
    });
  } catch (e) {
    return NextResponse.json({ detail: `The bridge is not reachable (${(e as Error).message})` }, { status: 502 });
  }
}

export { forward as GET, forward as POST, forward as PUT, forward as DELETE };

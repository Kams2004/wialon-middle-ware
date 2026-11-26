import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, checkPassword, createSession } from "@/lib/session";

// simple brute-force brake: 5 failures per address per 15 minutes
const failures = new Map<string, { n: number; until: number }>();
const WINDOW_MS = 15 * 60 * 1000;

function clientAddress(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
}

export async function POST(req: NextRequest) {
  const ip = clientAddress(req);
  const f = failures.get(ip);
  if (f && f.n >= 5 && f.until > Date.now()) {
    return NextResponse.json({ detail: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  if (!process.env.MONITOR_PASSWORD || !process.env.MONITOR_SESSION_SECRET) {
    return NextResponse.json({ detail: "MONITOR_PASSWORD / MONITOR_SESSION_SECRET are not set on the server." },
      { status: 503 });
  }
  let password = "";
  try {
    password = String((await req.json()).password ?? "");
  } catch { /* empty body */ }
  if (!(await checkPassword(password))) {
    const cur = f && f.until > Date.now() ? f : { n: 0, until: Date.now() + WINDOW_MS };
    failures.set(ip, { n: cur.n + 1, until: cur.until });
    await new Promise((r) => setTimeout(r, 600));
    return NextResponse.json({ detail: "Wrong password." }, { status: 401 });
  }
  failures.delete(ip);
  const { value, maxAge } = await createSession();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true, sameSite: "lax", path: "/", maxAge,
    secure: req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:",
  });
  return res;
}

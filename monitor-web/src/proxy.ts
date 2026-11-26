import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

// Every page and API route needs a valid session, except the login page and its API.
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (await verifySession(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ detail: "not signed in" }, { status: 401 });
  }
  // the address the visitor used: behind Apache, request.url says http://127.0.0.1:3000
  const proto = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
  const login = new URL(`${proto}://${host}/login`);
  if (pathname !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!login|api/auth/|api/health|_next/static|_next/image|favicon.ico|icon.svg).*)"],
};

import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

// Every page and API route needs a valid session, except the login page and its API.
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (await verifySession(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ detail: "not signed in" }, { status: 401 });
  }
  // a relative Location: behind Apache, request.url says http://, the visitor uses https://
  const next = pathname !== "/" ? `?next=${encodeURIComponent(pathname + search)}` : "";
  return new NextResponse(null, { status: 307, headers: { Location: `/login${next}` } });
}

export const config = {
  matcher: ["/((?!login|api/auth/|api/health|_next/static|_next/image|favicon.ico|icon.svg).*)"],
};

import { NextResponse, type NextRequest } from "next/server";

/**
 * Optional HTTP Basic Auth for the whole app. Set DASHBOARD_PASSWORD to enable it
 * (any username works). Recommended whenever the app is reachable by anyone other than you,
 * since there are no user accounts.
 *
 * Schedulers can call /api/scan with `Authorization: Bearer $CRON_SECRET` instead.
 */
export function middleware(request: NextRequest) {
  const header = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  if (request.nextUrl.pathname === "/api/scan" && cronSecret && header === `Bearer ${cronSecret}`) {
    return NextResponse.next();
  }

  const password = process.env.DASHBOARD_PASSWORD;
  if (!password) return NextResponse.next();

  if (header?.startsWith("Basic ")) {
    const decoded = atob(header.slice(6));
    if (decoded.slice(decoded.indexOf(":") + 1) === password) return NextResponse.next();
  }

  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="LeadScout"' },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

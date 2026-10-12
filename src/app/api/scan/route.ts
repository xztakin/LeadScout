import { NextResponse } from "next/server";
import { serverError } from "@/lib/api/http";
import { runScan, sourceStatuses } from "@/lib/scanner/scan";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET with `Authorization: Bearer $CRON_SECRET` runs a scan (for Vercel Cron and other schedulers).
 * Otherwise GET returns each source's status. Access is checked in middleware.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") === `Bearer ${secret}`) return POST();
  try {
    return NextResponse.json({ sources: await sourceStatuses() });
  } catch (err) {
    return serverError(err);
  }
}

/** Runs every configured automated source now. */
export async function POST() {
  try {
    return NextResponse.json({ results: await runScan() });
  } catch (err) {
    return serverError(err);
  }
}

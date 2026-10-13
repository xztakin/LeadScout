import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api/http";
import { schedulerStatus, startScheduler, stopScheduler } from "@/lib/scanner/scheduler";

export const dynamic = "force-dynamic";

/** Whether repeating scans are running. */
export async function GET() {
  return NextResponse.json(schedulerStatus());
}

const body = z.object({ running: z.boolean() });

/** `{ running: true }` starts repeating scans (the first right away); `{ running: false }` stops them. */
export async function POST(request: Request) {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Send { running: true | false }");
  return NextResponse.json(parsed.data.running ? startScheduler() : stopScheduler());
}

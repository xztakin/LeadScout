import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { listScanRuns } from "@/lib/db/runs";

export const dynamic = "force-dynamic";

const query = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  all: z.enum(["true", "false"]).optional(),
});

/** Scan history, most recent first. `all=true` includes scans where every source was skipped. */
export async function GET(request: NextRequest) {
  const parsed = query.safeParse(Object.fromEntries(request.nextUrl.searchParams.entries()));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Invalid query");
  try {
    return NextResponse.json(listScanRuns({ ...parsed.data, activeOnly: parsed.data.all !== "true" }));
  } catch (err) {
    return serverError(err);
  }
}

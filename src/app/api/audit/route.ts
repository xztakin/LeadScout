import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { listAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

const query = z.object({
  decision: z.enum(["all", "lead", "not"]).optional(),
  review: z.enum(["all", "unreviewed", "correct", "wrong"]).optional(),
  channel: z.string().optional(),
  q: z.string().max(200).optional(),
  sort: z.enum(["newest", "score"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export async function GET(request: NextRequest) {
  const params = Object.fromEntries([...request.nextUrl.searchParams.entries()].filter(([, v]) => v !== ""));
  const parsed = query.safeParse(params);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Invalid filters");
  try {
    return NextResponse.json(listAudit(parsed.data));
  } catch (err) {
    return serverError(err);
  }
}

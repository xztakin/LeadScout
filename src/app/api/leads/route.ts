import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { listLeads } from "@/lib/db/leads";
import { ingestPosts } from "@/lib/pipeline/process";
import { getManualSource, SourceInputError } from "@/lib/sources";
import { LEAD_STATUSES, LOCATION_TIERS } from "@/lib/types";

export const dynamic = "force-dynamic";

const listQuery = z.object({
  status: z.enum([...LEAD_STATUSES, "all"]).optional(),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  service: z.string().optional(),
  locationTier: z.enum(LOCATION_TIERS).optional(),
  location: z.string().optional(),
  legitimateOnly: z.enum(["true", "false"]).optional(),
});

export async function GET(request: NextRequest) {
  const params = Object.fromEntries(
    [...request.nextUrl.searchParams.entries()].filter(([, value]) => value !== ""),
  );
  const parsed = listQuery.safeParse(params);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Invalid filters");

  try {
    const leads = await listLeads({ ...parsed.data, legitimateOnly: parsed.data.legitimateOnly === "true" });
    return NextResponse.json({ leads });
  } catch (err) {
    return serverError(err);
  }
}

const ingestBody = z.object({
  sourceId: z.string().default("facebook-manual"),
  input: z.unknown(),
});

/** Ingest posts through a manual LeadSource, then analyze, score, respond, store and notify. */
export async function POST(request: NextRequest) {
  const parsed = ingestBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid request body");

  const source = getManualSource(parsed.data.sourceId);
  if (!source) return jsonError(`Unknown source "${parsed.data.sourceId}"`);

  try {
    const posts = await source.collect(parsed.data.input);
    const results = await ingestPosts(posts, source.id);
    return NextResponse.json({ results });
  } catch (err) {
    if (err instanceof SourceInputError) return jsonError(err.message);
    return serverError(err);
  }
}

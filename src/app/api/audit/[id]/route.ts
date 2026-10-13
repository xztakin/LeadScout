import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { reviewLead } from "@/lib/db/audit";

const body = z.object({ review: z.enum(["correct", "wrong"]).nullable() });

/** Records your review of the AI's decision ("wrong" also flips lead / not-a-lead; null undoes). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Send { review: 'correct' | 'wrong' | null }");
  try {
    return NextResponse.json({ lead: await reviewLead(id, parsed.data.review) });
  } catch (err) {
    if (err instanceof Error && err.message === "Lead not found") return jsonError(err.message, 404);
    return serverError(err);
  }
}

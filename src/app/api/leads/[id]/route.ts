import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { getLead, setLeadStatus, updateLead } from "@/lib/db/leads";
import { LEAD_STATUSES, type Lead } from "@/lib/types";

const patchBody = z.object({
  status: z.enum(LEAD_STATUSES).optional(),
  notes: z.string().max(5000).nullable().optional(),
  result: z.string().max(1000).nullable().optional(),
  ai_response: z.string().max(2000).nullable().optional(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = patchBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Invalid request body");

  try {
    let lead = await getLead(id);
    if (!lead) return jsonError("Lead not found", 404);

    const { status, ...fields } = parsed.data;
    const patch: Partial<Lead> = Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(patch).length > 0) lead = await updateLead(id, patch);
    if (status && status !== lead.status) lead = await setLeadStatus(lead, status);

    return NextResponse.json({ lead });
  } catch (err) {
    return serverError(err);
  }
}

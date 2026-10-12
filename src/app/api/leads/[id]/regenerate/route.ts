import { NextResponse, type NextRequest } from "next/server";
import { jsonError, serverError } from "@/lib/api/http";
import { getLead } from "@/lib/db/leads";
import { regenerateResponse } from "@/lib/pipeline/process";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const lead = await getLead(id);
    if (!lead) return jsonError("Lead not found", 404);
    return NextResponse.json({ lead: await regenerateResponse(lead) });
  } catch (err) {
    return serverError(err);
  }
}

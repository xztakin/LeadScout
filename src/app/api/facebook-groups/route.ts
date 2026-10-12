import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { resumeFacebookGroup } from "@/lib/db/facebook-group-skips";

const resumeBody = z.object({ groupId: z.string().trim().min(1).max(200) });

/** The person resumes a group after its join request is approved. */
export async function DELETE(request: Request) {
  const parsed = resumeBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("A group ID is required");
  try {
    resumeFacebookGroup(parsed.data.groupId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return serverError(err);
  }
}

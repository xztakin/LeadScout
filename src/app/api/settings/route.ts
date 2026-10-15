import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, serverError } from "@/lib/api/http";
import { getSettings, saveSettings } from "@/lib/db/settings";

export const dynamic = "force-dynamic";

const stringList = z.array(z.string().trim().min(1)).max(50);
const optionalText = z.string().trim().max(2000).transform((value) => value || null).nullable();

const settingsBody = z.object({
  business_name: z.string().trim().min(1, "Business name is required").max(200),
  website: optionalText,
  business_type: optionalText,
  home_location: optionalText,
  service_radius_miles: z.number().int().min(1).max(500),
  travel_radius_miles: z.number().int().min(0).max(1500),
  priority_locations: stringList,
  services_offered: stringList.min(1, "Add at least one service"),
  business_description: optionalText,
  response_style: optionalText,
  min_lead_score: z.number().int().min(0).max(100),
  notify_threshold: z.number().int().min(0).max(100),
  lead_rules: optionalText,
  scan_keywords: stringList,
  rss_feeds: z.array(z.string().trim().url("Each RSS feed must be a URL")).max(50),
  reddit_subreddits: stringList,
  job_search_terms: stringList,
  job_search_location: optionalText,
  facebook_groups: z
    .array(z.string().trim().regex(/^https:\/\/(www\.|m\.)?facebook\.com\/groups\/[^/?#]+/i, "Each Facebook group must be a facebook.com/groups/... URL"))
    .max(150), // tiered scanning (hot/warm/cold) keeps a long list manageable
});

export async function GET() {
  try {
    return NextResponse.json({ settings: await getSettings() });
  } catch (err) {
    return serverError(err);
  }
}

export async function PUT(request: NextRequest) {
  const parsed = settingsBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Invalid settings");
  try {
    return NextResponse.json({ settings: await saveSettings(parsed.data) });
  } catch (err) {
    return serverError(err);
  }
}

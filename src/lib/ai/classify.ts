import "server-only";
import { z } from "zod";
import { milesBetween } from "@/lib/geo/places";
import { generateJson } from "./llm";
import { businessContext, today } from "./business-context";
import type { RawPost } from "@/lib/sources";
import {
  GENERAL_SERVICE,
  LOCATION_TIERS,
  OTHER_SERVICE,
  type BusinessSettings,
  type LeadAnalysis,
} from "@/lib/types";

export function serviceCategories(settings: BusinessSettings): string[] {
  return [...settings.services_offered, GENERAL_SERVICE, OTHER_SERVICE];
}

function systemPrompt(settings: BusinessSettings): string {
  return `You qualify sales leads for a local business by reading social media posts.

${businessContext(settings)}
Today's date: ${today()}

Decide whether the post is a realistic lead: someone currently looking to hire (or asking for recommendations for) a service this business provides, for themselves or on behalf of someone else. This includes freelance or contract gigs posted by businesses or productions.
${settings.lead_rules ? `\nBusiness-specific lead rules (these override the general guidance below):\n${settings.lead_rules}\n` : ""}
Not legitimate leads:
- Service providers advertising themselves, or posts promoting a business
- Regular employment listings, unless the business-specific rules say otherwise; people offering to work for free/for exposure
- Requests for DIY tips, product recommendations, or tutorials
- Posts about events that have already happened, or reviews/complaints about past providers
- Requests clearly outside the service area, unless the post explicitly asks for (or welcomes) someone willing to travel there
- Requests for services the business doesn't offer
- Spam, jokes, or posts with no request at all

Score the lead from 0 to 100 using this rubric, then sum:
- Intent (0-40): explicitly asking to hire or for a recommendation = 30-40; asking about prices/availability or "thinking about" hiring = 15-29; no clear intent = 0-14.
- Service fit (0-25): wedding/bridal requests are the most valuable (21-25); photoshoots, special events, Halloween/SFX, cosplay, film/video and performances are strong (15-22); vague or general requests = 10-15; services not offered = 0-5.
- Location (0-20): in or next to a priority area = 17-20; elsewhere within the service radius = 10-16; location not mentioned = 7-10; outside the service area but asking for someone willing to travel = 4-8; outside the service area otherwise = 0-3.
- Timing and value (0-15): a specific upcoming date, multiple people (bridal party, cast, group), a paid production, or ongoing gig work = 10-15; no date or a single small job = 5-9; unpaid/trade-only or the date has passed = 0-4.
Non-legitimate posts should score 20 or below.

Field guidance:
- service_category: the closest match from the allowed list. Use "${GENERAL_SERVICE}" when they just want this kind of service (e.g. a hair stylist or makeup artist) without saying what for, and "${OTHER_SERVICE}" for anything that doesn't fit.
- location: the city/area as written in the post (or implied by a local group name), otherwise null.
- location_tier: "priority" if in or right next to a priority area, "service_area" if elsewhere within the radius, "outside" if beyond it, "unknown" if not stated.
- open_to_travel: true only if the post explicitly asks for or welcomes someone traveling to them (e.g. "anyone willing to travel to Richfield?"), otherwise false.
- event_date: the date or timeframe as the post states it ("next weekend", "June 14"), otherwise null. event_date_iso: your best resolution to YYYY-MM-DD relative to today's date, or null if it can't be pinned to a day.
- summary: one short sentence describing what they want, e.g. "Bride needs makeup for 5 bridesmaids on June 14 in Lehi."
- score_reason: one or two sentences explaining the score, mentioning the biggest positive and negative factors.`;
}

function responseSchema(settings: BusinessSettings) {
  const nullableString = { type: ["string", "null"] };
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "summary",
      "is_legitimate",
      "service_category",
      "service_detail",
      "location",
      "location_tier",
      "event_type",
      "event_date",
      "event_date_iso",
      "open_to_travel",
      "score_reason",
      "lead_score",
    ],
    properties: {
      summary: { type: "string" },
      is_legitimate: { type: "boolean" },
      service_category: { type: "string", enum: serviceCategories(settings) },
      service_detail: { ...nullableString, description: "Specific service requested, in a few words" },
      location: nullableString,
      location_tier: { type: "string", enum: [...LOCATION_TIERS] },
      event_type: { ...nullableString, description: "e.g. wedding, engagement photos, prom, film shoot" },
      event_date: nullableString,
      event_date_iso: nullableString,
      open_to_travel: { type: "boolean" },
      score_reason: { type: "string" },
      lead_score: { type: "integer", description: "0-100, per the rubric" },
    },
  };
}

const analysisSchema = z.object({
  summary: z.string(),
  is_legitimate: z.boolean(),
  service_category: z.string(),
  service_detail: z.string().nullable(),
  location: z.string().nullable(),
  location_tier: z.enum(LOCATION_TIERS),
  event_type: z.string().nullable(),
  event_date: z.string().nullable(),
  event_date_iso: z.string().nullable(),
  open_to_travel: z.boolean().catch(false),
  score_reason: z.string(),
  lead_score: z.coerce.number(),
});

export async function classifyPost(post: RawPost, settings: BusinessSettings): Promise<LeadAnalysis> {
  const userContent = [
    `Source: ${post.source}${post.kind === "listing" ? " (job board listing)" : ""}`,
    post.channel && `Posted in: ${post.channel}`,
    post.postedAt && `Posted at: ${post.postedAt}`,
    "",
    "Post:",
    post.text,
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n");

  const analysis = await generateJson(
    systemPrompt(settings),
    userContent,
    "lead_analysis",
    responseSchema(settings),
    analysisSchema,
  );

  let score = Math.round(Math.min(100, Math.max(0, analysis.lead_score)));

  // Decide in/out of area from real distance when the place is known; the model misjudges
  // distances (e.g. calls Richfield "outside" a 150-mile radius around American Fork).
  let locationTier = analysis.location_tier;
  let distanceNote = "";
  const miles = milesBetween(analysis.location, settings.home_location);
  if (miles !== null) {
    const home = settings.home_location?.split(",")[0];
    distanceNote = ` (About ${Math.round(miles)} miles from ${home}.)`;
    if (miles > settings.service_radius_miles) {
      locationTier = "outside";
    } else if (locationTier === "outside" || locationTier === "unknown") {
      // The model scored location as out of area (0-8 points); in-area is worth 10-16.
      if (locationTier === "outside") score = Math.min(100, score + 8);
      locationTier = "service_area";
    }
  }

  // Enforce rules models (especially small local ones) don't always follow.
  // Out-of-area posts only count when they explicitly ask for someone willing to travel.
  const isLegitimate = analysis.is_legitimate && (locationTier !== "outside" || analysis.open_to_travel);
  if (!isLegitimate) score = Math.min(score, 20);
  const isoDate = analysis.event_date_iso && /^\d{4}-\d{2}-\d{2}$/.test(analysis.event_date_iso)
    ? analysis.event_date_iso
    : null;

  const categories = serviceCategories(settings);
  const service = categories.find((c) => c.toLowerCase() === analysis.service_category.toLowerCase()) ?? OTHER_SERVICE;

  return {
    ...analysis,
    is_legitimate: isLegitimate,
    service_category: service,
    lead_score: score,
    location_tier: locationTier,
    event_date_iso: isoDate,
    score_reason:
      (analysis.is_legitimate && !isLegitimate ? `Outside the service area. ${analysis.score_reason}` : analysis.score_reason) +
      distanceNote,
  };
}

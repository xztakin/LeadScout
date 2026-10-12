import "server-only";
import { classifyPost } from "@/lib/ai/classify";
import { generateResponse } from "@/lib/ai/respond";
import { modelName } from "@/lib/ai/llm";
import {
  DuplicateLeadError,
  findSeenPost,
  insertLead,
  recentResponses,
  updateLead,
} from "@/lib/db/leads";
import { getSettings } from "@/lib/db/settings";
import { notifyLead, shouldNotify } from "@/lib/notifications";
import type { RawPost } from "@/lib/sources";
import { postKeys } from "@/lib/dedup";
import { recordChannelLead } from "@/lib/db/channel-stats";
import { facebookGroupId } from "@/lib/sources/facebook-group-id";
import { contentHash } from "@/lib/sources/normalize";
import type { BusinessSettings, Lead } from "@/lib/types";

export type IngestResult =
  | { status: "created"; lead: Lead }
  | { status: "duplicate"; lead: Lead | null; post: RawPost }
  | { status: "error"; error: string; post: RawPost };

/**
 * The core workflow, independent of where posts came from:
 * dedupe → classify & score → generate response → store → notify.
 */
export async function ingestPosts(
  posts: RawPost[],
  ingestionMethod: string,
  settings?: BusinessSettings,
): Promise<IngestResult[]> {
  settings ??= await getSettings();
  const results: IngestResult[] = [];
  for (const post of posts) {
    try {
      results.push(await ingestPost(post, ingestionMethod, settings));
    } catch (err) {
      console.error("[ingest] failed:", err);
      results.push({ status: "error", error: err instanceof Error ? err.message : String(err), post });
    }
  }
  return results;
}

async function ingestPost(post: RawPost, ingestionMethod: string, settings: BusinessSettings): Promise<IngestResult> {
  const hash = contentHash(post.text);

  const keys = postKeys(post);

  // Check before calling the AI so duplicates cost nothing. Matches saved leads and posts whose
  // leads were since deleted by retention (see lib/dedup.ts, db/retention.ts).
  const seen = await findSeenPost(post.source, keys);
  if (seen) return { status: "duplicate", lead: seen.lead, post };

  const analysis = await classifyPost(post, settings);

  let response: string | null = null;
  if (analysis.is_legitimate) {
    response = await generateResponse(
      { postText: post.text, postKind: post.kind ?? "post", analysis, avoid: await recentResponses() },
      settings,
    );
  }

  let lead: Lead;
  try {
    lead = await insertLead({
      source: post.source,
      source_channel: post.channel ?? null,
      ingestion_method: ingestionMethod,
      external_id: post.externalId,
      url: post.url,
      post_text: post.text,
      author_name: post.authorName ?? null,
      posted_at: post.postedAt ?? null,
      content_hash: hash,
      post_kind: post.kind ?? "post",
      is_legitimate: analysis.is_legitimate,
      lead_score: analysis.lead_score,
      score_reason: analysis.score_reason,
      summary: analysis.summary,
      service_category: analysis.service_category,
      service_detail: analysis.service_detail,
      location: analysis.location,
      location_tier: analysis.location_tier,
      event_type: analysis.event_type,
      event_date: analysis.event_date,
      event_date_iso: analysis.event_date_iso,
      analysis,
      model: modelName(),
      ai_response: response,
      response_history: [],
    }, keys);
  } catch (err) {
    if (err instanceof DuplicateLeadError) return { status: "duplicate", lead: null, post };
    throw err;
  }

  // Lead history per channel (e.g. Facebook group) drives how often each one is scanned.
  if (lead.is_legitimate) {
    const channelKey = post.channelKey ?? channelKeyFromUrl(post);
    if (channelKey) recordChannelLead(post.source, channelKey, lead.id, lead.lead_score);
  }

  if (shouldNotify(lead, settings) && (await notifyLead(lead))) {
    lead = await updateLead(lead.id, { notified_at: new Date().toISOString() });
  }

  return { status: "created", lead };
}

/** Writes a fresh response for a lead, avoiding the wording of its earlier drafts and other recent replies. */
export async function regenerateResponse(lead: Lead): Promise<Lead> {
  const settings = await getSettings();
  const history = lead.ai_response ? [lead.ai_response, ...lead.response_history] : lead.response_history;
  const others = (await recentResponses()).filter((text) => text !== lead.ai_response);

  const response = await generateResponse(
    {
      postText: lead.post_text,
      postKind: lead.post_kind,
      analysis: {
        summary: lead.summary ?? "",
        service_detail: lead.service_detail,
        location: lead.location,
        event_type: lead.event_type,
        event_date: lead.event_date,
      },
      avoid: [...history.slice(0, 5), ...others].slice(0, 10),
    },
    settings,
  );

  return updateLead(lead.id, { ai_response: response, response_history: history.slice(0, 20) });
}

/** For posts that didn't come with a channel key (e.g. pasted or emailed Facebook posts), use the group in the URL. */
function channelKeyFromUrl(post: RawPost): string | null {
  if (post.source !== "facebook" || !post.url || !/\/groups\//.test(post.url)) return null;
  try {
    return facebookGroupId(post.url);
  } catch {
    return null;
  }
}

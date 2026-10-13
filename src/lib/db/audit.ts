import "server-only";
import { db } from "./client";
import { getLead, updateLead } from "./leads";
import { getSettings } from "./settings";
import type { Lead } from "@/lib/types";

/** Everything the Audit page needs to review the AI's decisions. */

export interface AuditFilters {
  decision?: "all" | "lead" | "not";
  review?: "all" | "unreviewed" | "correct" | "wrong";
  channel?: string;
  q?: string;
  sort?: "newest" | "score";
  limit?: number;
  offset?: number;
}

export interface AuditRow extends Pick<
  Lead,
  | "id" | "source" | "source_channel" | "url" | "post_text" | "author_name" | "posted_at" | "created_at" | "is_legitimate"
  | "lead_score" | "score_reason" | "summary" | "service_category" | "location" | "location_tier" | "event_date"
  | "event_date_iso" | "status" | "review" | "reviewed_at" | "model" | "ai_response"
> {
  /** What the AI decided (differs from is_legitimate when you marked it wrong). */
  ai_decision: boolean;
  evidence: {
    author_role?: string;
    intent?: string;
    hiring_for_hair_or_makeup?: boolean;
    hair_makeup_quote?: string | null;
    request_quote?: string | null;
    offer_quote?: string | null;
  };
}

export function listAudit(filters: AuditFilters) {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (filters.decision === "lead") where.push("is_legitimate = 1");
  if (filters.decision === "not") where.push("is_legitimate = 0");
  if (filters.review === "unreviewed") where.push("review is null");
  if (filters.review === "correct" || filters.review === "wrong") {
    where.push("review = @review");
    params.review = filters.review;
  }
  if (filters.channel) {
    where.push("coalesce(source_channel, source) = @channel");
    params.channel = filters.channel;
  }
  if (filters.q?.trim()) {
    where.push("(post_text like @q escape '\\' or summary like @q escape '\\' or score_reason like @q escape '\\')");
    params.q = `%${filters.q.trim().replace(/[\\%_]/g, "\\$&")}%`;
  }
  const clause = where.length ? `where ${where.join(" and ")}` : "";
  const order = filters.sort === "score" ? "lead_score desc, created_at desc" : "created_at desc";
  const limit = Math.min(200, filters.limit ?? 50);
  const offset = filters.offset ?? 0;

  const rows = db()
    .prepare(`select * from leads ${clause} order by ${order} limit ${limit} offset ${offset}`)
    .all(params) as (Omit<Lead, "analysis" | "is_legitimate"> & { analysis: string | null; is_legitimate: number })[];
  const total = (db().prepare(`select count(*) as n from leads ${clause}`).get(params) as { n: number }).n;

  const counts = db()
    .prepare(
      `select count(*) as analyzed, sum(is_legitimate) as leads, sum(review is not null) as reviewed,
              sum(review = 'correct') as correct, sum(review = 'wrong') as wrong from leads`,
    )
    .get() as Record<string, number | null>;
  const channels = db()
    .prepare("select coalesce(source_channel, source) as channel, count(*) as n from leads group by 1 order by n desc")
    .all() as { channel: string; n: number }[];

  return {
    total,
    counts: {
      analyzed: counts.analyzed ?? 0,
      leads: counts.leads ?? 0,
      notLeads: (counts.analyzed ?? 0) - (counts.leads ?? 0),
      reviewed: counts.reviewed ?? 0,
      correct: counts.correct ?? 0,
      wrong: counts.wrong ?? 0,
    },
    channels,
    rows: rows.map((row): AuditRow => {
      let analysis: Record<string, unknown> = {};
      try {
        analysis = row.analysis ? JSON.parse(row.analysis) : {};
      } catch {
        analysis = {};
      }
      const isLead = Boolean(row.is_legitimate);
      return {
        id: row.id, source: row.source, source_channel: row.source_channel, url: row.url, post_text: row.post_text,
        author_name: row.author_name, posted_at: row.posted_at, created_at: row.created_at, is_legitimate: isLead,
        lead_score: row.lead_score, score_reason: row.score_reason, summary: row.summary, service_category: row.service_category,
        location: row.location, location_tier: row.location_tier, event_date: row.event_date, event_date_iso: row.event_date_iso,
        status: row.status, review: row.review, reviewed_at: row.reviewed_at, model: row.model, ai_response: row.ai_response,
        ai_decision: row.review === "wrong" ? !isLead : isLead,
        evidence: {
          author_role: analysis.author_role as string | undefined,
          intent: analysis.intent as string | undefined,
          hiring_for_hair_or_makeup: analysis.hiring_for_hair_or_makeup as boolean | undefined,
          hair_makeup_quote: analysis.hair_makeup_quote as string | null | undefined,
          request_quote: analysis.request_quote as string | null | undefined,
          offer_quote: analysis.offer_quote as string | null | undefined,
        },
      };
    }),
  };
}

/**
 * Records a review. "wrong" flips the decision: a wrong lead becomes not-a-lead (dismissed); a wrong
 * rejection becomes a lead (score raised to at least the dashboard minimum so it shows up). Clearing
 * a review (null) undoes a flip.
 */
export async function reviewLead(id: string, review: "correct" | "wrong" | null): Promise<Lead> {
  const lead = await getLead(id);
  if (!lead) throw new Error("Lead not found");
  const settings = await getSettings();
  const now = new Date().toISOString();
  const flippedBefore = lead.review === "wrong";
  const flipNow = review === "wrong";
  const patch: Partial<Lead> = { review, reviewed_at: review ? now : null };

  if (flippedBefore !== flipNow) {
    const ai = lead.analysis as { is_legitimate?: boolean; lead_score?: number } | null;
    if (!flipNow && typeof ai?.lead_score === "number") {
      // Undoing a correction: put back exactly what the AI decided.
      patch.is_legitimate = Boolean(ai.is_legitimate);
      patch.lead_score = ai.lead_score;
    } else {
      // Flip the decision. Non-leads stay "new" like the classifier stores them; the low score hides them.
      const becomesLead = !lead.is_legitimate;
      patch.is_legitimate = becomesLead;
      patch.lead_score = becomesLead ? Math.max(lead.lead_score, settings.min_lead_score) : Math.min(lead.lead_score, 15);
    }
    if (flipNow && patch.is_legitimate && lead.status === "dismissed") {
      patch.status = "new";
      patch.dismissed_at = null;
    }
  }
  return updateLead(id, patch);
}

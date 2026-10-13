import "server-only";
import { randomUUID } from "node:crypto";
import { SqliteError } from "better-sqlite3";
import { db } from "./client";
import { assertColumns, decodeRow, encodeRow } from "./rows";
import type { Lead, LeadStatus } from "@/lib/types";

export type NewLead = Omit<
  Lead,
  | "id"
  | "status"
  | "result"
  | "notes"
  | "created_at"
  | "updated_at"
  | "responded_at"
  | "replied_at"
  | "booked_at"
  | "dismissed_at"
  | "notified_at"
  | "review"
  | "reviewed_at"
>;

const LEAD_COLUMNS = [
  "id", "source", "source_channel", "ingestion_method", "external_id", "url", "post_text", "author_name",
  "posted_at", "content_hash", "post_kind", "is_legitimate", "lead_score", "score_reason", "summary",
  "service_category", "service_detail", "location", "location_tier", "event_type", "event_date",
  "event_date_iso", "analysis", "model", "ai_response", "response_history", "status", "result", "notes",
  "created_at", "updated_at", "responded_at", "replied_at", "booked_at", "dismissed_at", "notified_at",
  "review", "reviewed_at",
] as const;

const toLead = (row: unknown) => decodeRow<Lead>(row, { json: ["analysis", "response_history"], booleans: ["is_legitimate"] });

export interface LeadFilters {
  status?: LeadStatus | "all";
  minScore?: number;
  service?: string;
  locationTier?: string;
  location?: string;
  legitimateOnly?: boolean;
  limit?: number;
}

export async function listLeads(filters: LeadFilters = {}): Promise<Lead[]> {
  const where: string[] = [];
  const params: Record<string, string | number> = {};

  if (filters.status && filters.status !== "all") {
    where.push("status = @status");
    params.status = filters.status;
  }
  if (filters.minScore) {
    where.push("lead_score >= @minScore");
    params.minScore = filters.minScore;
  }
  if (filters.service) {
    where.push("service_category = @service");
    params.service = filters.service;
  }
  if (filters.locationTier) {
    where.push("location_tier = @locationTier");
    params.locationTier = filters.locationTier;
  }
  if (filters.location) {
    where.push(`location like @location escape '\\'`);
    params.location = `%${filters.location.replace(/[\\%_]/g, "\\$&")}%`;
  }
  if (filters.legitimateOnly) where.push("is_legitimate = 1");
  params.limit = filters.limit ?? 200;

  const rows = db()
    .prepare(
      `select * from leads ${where.length ? `where ${where.join(" and ")}` : ""}
       order by lead_score desc, created_at desc limit @limit`,
    )
    .all(params);
  return rows.map(toLead);
}

export async function getLead(id: string): Promise<Lead | null> {
  const row = db().prepare("select * from leads where id = ?").get(id);
  return row ? toLead(row) : null;
}

/**
 * Looks a post up by its keys (see lib/dedup.ts). Returns null if it's new; otherwise the stored
 * lead, or { lead: null } if it was seen before but its lead has since been deleted by retention.
 */
export async function findSeenPost(source: string, keys: string[]): Promise<{ lead: Lead | null } | null> {
  if (keys.length === 0) return null;
  const row = db()
    .prepare(
      `select l.* , k.key as matched_key from post_keys k left join leads l on l.id = k.lead_id
       where k.source = ? and k.key in (${keys.map(() => "?").join(", ")})
       order by l.id is null limit 1`,
    )
    .get(source, ...keys) as (Record<string, unknown> & { matched_key?: string }) | undefined;
  if (!row) return null;
  if (!row.id) return { lead: null };
  delete row.matched_key;
  return { lead: toLead(row) };
}

export class DuplicateLeadError extends Error {
  constructor() {
    super("This post has already been added.");
  }
}

/** Saves a lead and its dedup keys atomically; throws DuplicateLeadError if any key is already taken. */
export async function insertLead(lead: NewLead, keys: string[]): Promise<Lead> {
  const row = encodeRow({ id: randomUUID(), ...lead });
  const columns = Object.keys(row);
  assertColumns(columns, LEAD_COLUMNS);
  try {
    const database = db();
    database.transaction(() => {
      database
        .prepare(`insert into leads (${columns.join(", ")}) values (${columns.map((c) => `@${c}`).join(", ")})`)
        .run(row);
      const addKey = database.prepare("insert into post_keys (source, key, lead_id) values (?, ?, ?)");
      for (const key of keys) addKey.run(lead.source, key, row.id);
    })();
  } catch (err) {
    // A race with a concurrent insert of the same post (unique leads columns or a post_keys key).
    if (err instanceof SqliteError && /^SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)$/.test(err.code)) {
      throw new DuplicateLeadError();
    }
    throw err;
  }
  return (await getLead(row.id as string))!;
}

export async function updateLead(id: string, patch: Partial<Lead>): Promise<Lead> {
  const fields: Partial<Lead> = { ...patch };
  delete fields.id;
  delete fields.created_at;
  const row = encodeRow({ ...fields, updated_at: new Date().toISOString() });
  const columns = Object.keys(row);
  assertColumns(columns, LEAD_COLUMNS);
  const result = db()
    .prepare(`update leads set ${columns.map((c) => `${c} = @${c}`).join(", ")} where id = @__id`)
    .run({ ...row, __id: id });
  if (result.changes === 0) throw new Error("Lead not found");
  return (await getLead(id))!;
}

/** Applies a status change, stamping the matching timestamp(s) the first time a stage is reached. */
export async function setLeadStatus(lead: Lead, status: LeadStatus): Promise<Lead> {
  const now = new Date().toISOString();
  const patch: Partial<Lead> = { status };
  const reachesResponded = status === "responded" || status === "replied" || status === "booked";
  if (reachesResponded && !lead.responded_at) patch.responded_at = now;
  if ((status === "replied" || status === "booked") && !lead.replied_at) patch.replied_at = now;
  if (status === "booked" && !lead.booked_at) patch.booked_at = now;
  if (status === "dismissed" && !lead.dismissed_at) patch.dismissed_at = now;
  return updateLead(lead.id, patch);
}

/** Recent AI responses, used to keep new responses from repeating the same wording. */
export async function recentResponses(limit = 8): Promise<string[]> {
  const rows = db()
    .prepare("select ai_response from leads where ai_response is not null order by created_at desc limit ?")
    .all(limit) as { ai_response: string }[];
  return rows.map((row) => row.ai_response);
}

export type AnalyticsLeadRow = Pick<
  Lead,
  | "source"
  | "source_channel"
  | "is_legitimate"
  | "lead_score"
  | "service_category"
  | "status"
  | "created_at"
  | "responded_at"
  | "replied_at"
  | "booked_at"
>;

export async function listLeadsForAnalytics(): Promise<AnalyticsLeadRow[]> {
  const rows = db()
    .prepare(
      `select source, source_channel, is_legitimate, lead_score, service_category, status,
              created_at, responded_at, replied_at, booked_at
       from leads`,
    )
    .all();
  return rows.map((row) => decodeRow<AnalyticsLeadRow>(row, { booleans: ["is_legitimate"] }));
}

/**
 * Drops posts seen before (any key matches a saved or recently deleted post), and duplicates
 * within the batch itself, keeping the first copy.
 */
export async function filterNewPosts<T extends { source: string; keys: string[] }>(posts: T[]): Promise<T[]> {
  const fresh: T[] = [];
  const batchKeys = new Set<string>();
  for (const post of posts) {
    const scoped = post.keys.map((key) => `${post.source}|${key}`);
    if (scoped.some((key) => batchKeys.has(key))) continue;
    if (await findSeenPost(post.source, post.keys)) continue;
    scoped.forEach((key) => batchKeys.add(key));
    fresh.push(post);
  }
  return fresh;
}

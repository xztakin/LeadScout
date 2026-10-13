import "server-only";
import type Database from "better-sqlite3";

/**
 * Deletes old leads. Leads still "new" or "dismissed" after LEAD_RETENTION_DAYS (default 7) are
 * removed; leads you responded to are kept for outcome tracking and analytics unless
 * LEAD_RETENTION_KEEP_ACTIVE=false. LEAD_RETENTION_DAYS=0 keeps everything.
 *
 * The dedup keys of deleted posts stay in post_keys for SEEN_POSTS_DAYS so scanners don't re-alert
 * on them. Keys of leads that still exist are never removed.
 */
const SEEN_POSTS_DAYS = 30;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

let lastPrunedAt = 0;

export function retentionDays(): number {
  const days = Number(process.env.LEAD_RETENTION_DAYS ?? 7);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

export function pruneOldRows(database: Database.Database): { leads: number; seen: number } {
  lastPrunedAt = Date.now();
  let leads = 0;
  const days = retentionDays();
  if (days > 0) {
    const keepActive = process.env.LEAD_RETENTION_KEEP_ACTIVE !== "false";
    leads = database
      .prepare(
        `delete from leads where created_at < ? ${keepActive ? "and status in ('new', 'dismissed')" : ""}`,
      )
      .run(daysAgo(days)).changes;
  }
  const seen = database
    .prepare("delete from post_keys where seen_at < ? and (lead_id is null or lead_id not in (select id from leads))")
    .run(daysAgo(Math.max(SEEN_POSTS_DAYS, days))).changes;
  // Lead history behind scan tiers (channel_leads) is kept longer than leads themselves.
  database.prepare("delete from channel_leads where found_at < ?").run(daysAgo(180));
  // Every post read (the posts table) is kept as long as leads (POST_RETENTION_DAYS to change;
  // 0 keeps everything); posts whose lead still exists are kept with it.
  const postDays = Number(process.env.POST_RETENTION_DAYS ?? days);
  if (Number.isFinite(postDays) && postDays > 0) {
    database
      .prepare("delete from posts where last_seen_at < ? and (lead_id is null or lead_id not in (select id from leads))")
      .run(daysAgo(postDays));
  }
  database.prepare("delete from channel_post_dates where posted_at < ?").run(daysAgo(120));
  // Scan history (the Runs tab) covers the last 30 days.
  database.prepare("delete from source_runs where run_id in (select id from scan_runs where started_at < ?)").run(daysAgo(30));
  database.prepare("delete from scan_runs where started_at < ?").run(daysAgo(30));
  // "Already read" markers for scans only need to cover recent posts.
  database.prepare("delete from channel_seen_posts where seen_at < ?").run(daysAgo(30));
  if (leads || seen) console.log(`[db] retention: deleted ${leads} old lead(s), ${seen} old seen-post key(s)`);
  return { leads, seen };
}

/** Runs pruneOldRows at most once an hour; called whenever the database is used. */
export function maybePrune(database: Database.Database) {
  if (Date.now() - lastPrunedAt >= PRUNE_EVERY_MS) pruneOldRows(database);
}

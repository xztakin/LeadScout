import "server-only";
import { db } from "./client";

/** History per channel (Facebook group, subreddit...) that drives scan tiers. See scanner/group-tiers.ts. */

export interface ChannelStats {
  channelKey: string;
  name: string | null;
  /** Manual tier pin, if any (npm run facebook:tier). */
  pinnedTier: "hot" | "warm" | "cold" | null;
  scans: number;
  firstScannedAt: string | null;
  lastScannedAt: string | null;
  leads30: number;
  leads90: number;
  strongLeads30: number;
  lastLeadAt: string | null;
}

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

export function recordChannelScan(source: string, channelKey: string, name: string | null, posts: number): void {
  const now = new Date().toISOString();
  db()
    .prepare(
      `insert into channel_scans (source, channel_key, name, first_scanned_at, last_scanned_at, scans, last_posts)
       values (@source, @channelKey, @name, @now, @now, 1, @posts)
       on conflict (source, channel_key) do update set
         name = coalesce(excluded.name, channel_scans.name),
         last_scanned_at = excluded.last_scanned_at,
         scans = channel_scans.scans + 1,
         last_posts = excluded.last_posts`,
    )
    .run({ source, channelKey, name, now, posts });
}

export function recordChannelLead(source: string, channelKey: string, leadId: string, score: number): void {
  db()
    .prepare("insert or ignore into channel_leads (source, channel_key, lead_id, lead_score) values (?, ?, ?, ?)")
    .run(source, channelKey, leadId, score);
}

/** Stats for the given channels (missing ones come back with zero history). */
export function channelStats(source: string, channelKeys: string[], strongScore = 70): Map<string, ChannelStats> {
  const scans = db().prepare("select * from channel_scans where source = ?").all(source) as {
    channel_key: string; name: string | null; scans: number; first_scanned_at: string; last_scanned_at: string;
  }[];
  const leads = db()
    .prepare(
      `select channel_key,
              sum(found_at >= @d30) as leads30,
              count(*) as leads90,
              sum(found_at >= @d30 and lead_score >= @strong) as strong30,
              max(found_at) as last_lead_at
       from channel_leads where source = @source and found_at >= @d90 group by channel_key`,
    )
    .all({ source, d30: daysAgo(30), d90: daysAgo(90), strong: strongScore }) as {
      channel_key: string; leads30: number; leads90: number; strong30: number; last_lead_at: string;
    }[];

  const pins = db().prepare("select channel_key, tier from channel_overrides where source = ?").all(source) as {
    channel_key: string; tier: "hot" | "warm" | "cold";
  }[];

  const result = new Map<string, ChannelStats>();
  for (const key of channelKeys) {
    const scan = scans.find((s) => s.channel_key === key);
    const lead = leads.find((l) => l.channel_key === key);
    result.set(key, {
      channelKey: key,
      name: scan?.name ?? null,
      pinnedTier: pins.find((p) => p.channel_key === key)?.tier ?? null,
      scans: scan?.scans ?? 0,
      firstScannedAt: scan?.first_scanned_at ?? null,
      lastScannedAt: scan?.last_scanned_at ?? null,
      leads30: lead?.leads30 ?? 0,
      leads90: lead?.leads90 ?? 0,
      strongLeads30: lead?.strong30 ?? 0,
      lastLeadAt: lead?.last_lead_at ?? null,
    });
  }
  return result;
}

/** Pins a channel to a tier (or unpins it with null). Pinning makes it due on the next run. */
export function setChannelTier(source: string, channelKey: string, tier: "hot" | "warm" | "cold" | null): void {
  const database = db();
  if (tier === null) {
    database.prepare("delete from channel_overrides where source = ? and channel_key = ?").run(source, channelKey);
    return;
  }
  database.transaction(() => {
    database
      .prepare(
        `insert into channel_overrides (source, channel_key, tier) values (?, ?, ?)
         on conflict (source, channel_key) do update set tier = excluded.tier, set_at = excluded.set_at`,
      )
      .run(source, channelKey, tier);
    // Due immediately: pretend the last scan was long ago (keeps its scan count and name).
    database
      .prepare("update channel_scans set last_scanned_at = '1970-01-01T00:00:00.000Z' where source = ? and channel_key = ?")
      .run(source, channelKey);
  })();
}

/** Keys of posts already read in a channel (any earlier scan in the last 30 days). */
export function seenPostKeys(source: string, channelKey: string): Set<string> {
  const rows = db()
    .prepare("select post_key from channel_seen_posts where source = ? and channel_key = ?")
    .all(source, channelKey) as { post_key: string }[];
  return new Set(rows.map((r) => r.post_key));
}

/** When each post in a channel was first read (ms), for the late-post window in the group reader. */
export function seenPostTimes(source: string, channelKey: string): Map<string, number> {
  const rows = db()
    .prepare("select post_key, seen_at from channel_seen_posts where source = ? and channel_key = ?")
    .all(source, channelKey) as { post_key: string; seen_at: string }[];
  return new Map(rows.map((r) => [r.post_key, Date.parse(r.seen_at)]));
}

/**
 * Remembers posts read in a channel. Keeps the time a post was first read (passing it again in a
 * later scan doesn't refresh it): the group reader uses that to tell posts it read recently, which
 * a late-approved post can still appear among, from ones it read long ago (Nov 3).
 */
export function rememberSeenPosts(source: string, channelKey: string, postKeys: string[]): void {
  const database = db();
  const upsert = database.prepare(
    `insert into channel_seen_posts (source, channel_key, post_key) values (?, ?, ?)
     on conflict (source, channel_key, post_key) do nothing`,
  );
  database.transaction(() => {
    for (const key of new Set(postKeys)) upsert.run(source, channelKey, key);
  })();
}

/** Reference points (post id → date) for a channel; see PostDateChecker. */
export function postDatePoints(source: string, channelKey: string): { id: string; time: number }[] {
  const rows = db()
    .prepare("select post_id, posted_at from channel_post_dates where source = ? and channel_key = ?")
    .all(source, channelKey) as { post_id: string; posted_at: string }[];
  return rows.map((r) => ({ id: r.post_id, time: Date.parse(r.posted_at) }));
}

export function rememberPostDates(source: string, channelKey: string, points: { id: string; time: number }[]): void {
  const database = db();
  const upsert = database.prepare(
    "insert or replace into channel_post_dates (source, channel_key, post_id, posted_at) values (?, ?, ?, ?)",
  );
  database.transaction(() => {
    for (const p of points) upsert.run(source, channelKey, p.id, new Date(p.time).toISOString());
  })();
}

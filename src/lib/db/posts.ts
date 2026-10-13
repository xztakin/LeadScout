import "server-only";
import type { RawPost } from "@/lib/sources/types";
import { db } from "./client";

/** What a scan did with a post it read (see the posts table in migrations.ts). */
export type PostOutcome = "too_old" | "filtered" | "analyzed" | "already_analyzed" | "held";

// When a post is read again, keep its most informative outcome: analyzed beats everything, and a
// post the filter passed beats one it dropped (e.g. after keywords change).
const RANK: Record<PostOutcome, number> = { too_old: 0, filtered: 1, held: 2, already_analyzed: 3, analyzed: 4 };
const rankSql = (column: string) =>
  `case ${column} ${Object.entries(RANK).map(([outcome, rank]) => `when '${outcome}' then ${rank}`).join(" ")} end`;

/** Records posts a scan read, with what happened to each. Re-reading a post updates it. */
export function recordPosts(entries: { post: RawPost; outcome: PostOutcome; filterReason?: string | null }[]) {
  if (entries.length === 0) return;
  const now = new Date().toISOString();
  const upsert = db().prepare(`
    insert into posts (source, external_id, source_channel, channel_key, url, author_name, post_text, posted_at,
                       post_kind, outcome, filter_reason, first_seen_at, last_seen_at)
    values (@source, @external_id, @source_channel, @channel_key, @url, @author_name, @post_text, @posted_at,
            @post_kind, @outcome, @filter_reason, @now, @now)
    on conflict (source, external_id) do update set
      last_seen_at = excluded.last_seen_at,
      post_text = excluded.post_text,
      url = coalesce(excluded.url, posts.url),
      author_name = coalesce(excluded.author_name, posts.author_name),
      posted_at = coalesce(excluded.posted_at, posts.posted_at),
      outcome = case when ${rankSql("excluded.outcome")} > ${rankSql("posts.outcome")} then excluded.outcome else posts.outcome end,
      filter_reason = coalesce(excluded.filter_reason, posts.filter_reason)
  `);
  db().transaction(() => {
    for (const { post, outcome, filterReason } of entries) {
      upsert.run({
        source: post.source,
        external_id: post.externalId,
        source_channel: post.channel ?? null,
        channel_key: post.channelKey ?? null,
        url: post.url,
        author_name: post.authorName ?? null,
        post_text: post.text,
        posted_at: post.postedAt ?? null,
        post_kind: post.kind ?? "post",
        outcome,
        filter_reason: filterReason ?? null,
        now,
      });
    }
  })();
}

/** Links read posts to the lead rows their analysis created. */
export function linkPostsToLeads(links: { source: string; externalId: string; leadId: string }[]) {
  const update = db().prepare("update posts set lead_id = ?, outcome = 'analyzed' where source = ? and external_id = ?");
  db().transaction(() => {
    for (const { source, externalId, leadId } of links) update.run(leadId, source, externalId);
  })();
}

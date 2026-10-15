/**
 * Schema migrations, applied in order on startup. Append new ones; never edit applied ones.
 * Conventions: arrays and objects are JSON text, booleans are 0/1, timestamps are ISO-8601 UTC text.
 */
const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const migrations: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: "init",
    sql: `
      create table business_settings (
        id                    integer primary key check (id = 1),
        business_name         text not null,
        website               text,
        business_type         text,
        home_location         text,
        service_radius_miles  integer not null default 40,
        priority_locations    text not null default '[]',
        services_offered      text not null default '[]',
        business_description  text,
        response_style        text,
        min_lead_score        integer not null default 40 check (min_lead_score between 0 and 100),
        notify_threshold      integer not null default 70 check (notify_threshold between 0 and 100),
        lead_rules            text,
        scan_keywords         text not null default '[]',
        rss_feeds             text not null default '[]',
        reddit_subreddits     text not null default '[]',
        job_search_terms      text not null default '[]',
        job_search_location   text,
        facebook_groups       text not null default '[]',
        updated_at            text not null default ${NOW}
      );

      create table leads (
        id                text primary key,

        -- ingestion
        source            text not null,          -- e.g. 'facebook', 'reddit'
        source_channel    text,                   -- e.g. a Facebook group or subreddit name
        ingestion_method  text not null default 'manual',
        external_id       text not null,          -- stable id within the source (normalized URL, post id...)
        url               text,
        post_text         text not null,
        author_name       text,
        posted_at         text,
        content_hash      text not null,          -- hash of normalized post text, for duplicate detection
        post_kind         text not null default 'post' check (post_kind in ('post', 'listing')),

        -- classification
        is_legitimate     integer not null default 0,
        lead_score        integer not null default 0 check (lead_score between 0 and 100),
        score_reason      text,
        summary           text,
        service_category  text,
        service_detail    text,
        location          text,
        location_tier     text,                   -- priority | service_area | outside | unknown
        event_type        text,
        event_date        text,                   -- as mentioned in the post
        event_date_iso    text,                   -- YYYY-MM-DD, when resolvable
        analysis          text,                   -- raw model output (JSON)
        model             text,

        -- response
        ai_response       text,
        response_history  text not null default '[]',

        -- tracking
        status            text not null default 'new'
                            check (status in ('new', 'responded', 'replied', 'booked', 'dismissed')),
        result            text,
        notes             text,
        created_at        text not null default ${NOW},
        updated_at        text not null default ${NOW},
        responded_at      text,
        replied_at        text,
        booked_at         text,
        dismissed_at      text,
        notified_at       text,

        unique (source, external_id),
        unique (source, content_hash)
      );

      create index leads_status_idx on leads (status);
      create index leads_score_idx on leads (lead_score desc, created_at desc);

      create table source_state (
        source_id        text primary key,
        cursor           text,                    -- JSON
        last_run_at      text,
        last_success_at  text,
        last_error       text,
        last_fetched     integer not null default 0,
        last_matched     integer not null default 0,
        last_created     integer not null default 0
      );
    `,
  },
  {
    id: 2,
    name: "retention",
    sql: `
      -- Keys of every post ever saved, kept after old leads are deleted so the scanner
      -- doesn't analyze (and alert on) the same post again.
      create table seen_posts (
        source        text not null,
        external_id   text not null,
        content_hash  text not null,
        seen_at       text not null default ${NOW}
      );
      create index seen_posts_external_idx on seen_posts (source, external_id);
      create index seen_posts_hash_idx on seen_posts (source, content_hash);
      create index seen_posts_seen_at_idx on seen_posts (seen_at);
      insert into seen_posts (source, external_id, content_hash, seen_at)
        select source, external_id, content_hash, created_at from leads;

      create index leads_created_at_idx on leads (created_at);
    `,
  },
  {
    id: 3,
    name: "facebook_group_skips",
    sql: `
      create table facebook_group_skips (
        group_id text primary key,
        name text not null,
        url text not null,
        reason text not null
      );
    `,
  },
  {
    id: 4,
    name: "post_keys",
    sql: `
      -- Every key identifying a saved post (source id, text hash, Facebook post id, text prefix).
      -- A new post matching any key from the same source is a duplicate. Replaces seen_posts and,
      -- like it, outlives deleted leads for a while so scans don't re-alert on them.
      create table post_keys (
        source   text not null,
        key      text not null,
        lead_id  text,
        seen_at  text not null default ${NOW},
        primary key (source, key)
      );
      create index post_keys_seen_at_idx on post_keys (seen_at);
      create index post_keys_lead_idx on post_keys (lead_id);

      insert or ignore into post_keys (source, key, lead_id, seen_at)
        select source, 'id:' || external_id, id, created_at from leads;
      insert or ignore into post_keys (source, key, lead_id, seen_at)
        select source, 'hash:' || content_hash, id, created_at from leads;
      insert or ignore into post_keys (source, key, seen_at)
        select source, 'id:' || external_id, seen_at from seen_posts;
      insert or ignore into post_keys (source, key, seen_at)
        select source, 'hash:' || content_hash, seen_at from seen_posts;
      drop table seen_posts;
    `,
  },
  {
    id: 5,
    name: "channel_stats",
    sql: `
      -- Per-channel history (e.g. per Facebook group) used to rank how often each is scanned.
      -- Kept separately from leads so it survives lead retention.
      create table channel_scans (
        source            text not null,
        channel_key       text not null,
        name              text,
        first_scanned_at  text not null,
        last_scanned_at   text not null,
        scans             integer not null default 0,
        last_posts        integer not null default 0,
        primary key (source, channel_key)
      );
      create table channel_leads (
        source       text not null,
        channel_key  text not null,
        lead_id      text not null,
        lead_score   integer not null,
        found_at     text not null default ${NOW},
        primary key (source, lead_id)
      );
      create index channel_leads_lookup_idx on channel_leads (source, channel_key, found_at);
    `,
  },
  {
    id: 6,
    name: "channel_overrides",
    sql: `
      -- Manual tier pins (e.g. "always scan this group as hot"), set with npm run facebook:tier.
      create table channel_overrides (
        source       text not null,
        channel_key  text not null,
        tier         text not null check (tier in ('hot', 'warm', 'cold')),
        set_at       text not null default ${NOW},
        primary key (source, channel_key)
      );
    `,
  },
  {
    id: 7,
    name: "channel_seen_posts",
    sql: `
      -- Every post read in a channel (e.g. a Facebook group), analyzed or not, so the next scan
      -- can stop once it reaches posts it has already read. Pruned after 30 days.
      create table channel_seen_posts (
        source       text not null,
        channel_key  text not null,
        post_key     text not null,
        seen_at      text not null default ${NOW},
        primary key (source, channel_key, post_key)
      );
      create index channel_seen_posts_seen_at_idx on channel_seen_posts (seen_at);
    `,
  },
  {
    id: 8,
    name: "lead_review",
    sql: `
      -- Manual review from the Audit page: was the AI's lead / not-a-lead decision right?
      -- 'correct' or 'wrong' (a wrong decision is also flipped in is_legitimate). Null = not reviewed.
      alter table leads add column review text check (review in ('correct', 'wrong'));
      alter table leads add column reviewed_at text;
      create index leads_review_idx on leads (review);
    `,
  },
  {
    id: 9,
    name: "posts",
    sql: `
      -- Every post a scan reads, whether or not the keyword filter sends it to the AI, with what
      -- happened to it. The leads table holds only the posts the AI analyzed (linked by lead_id).
      -- outcome: too_old (older than the scan window), filtered (failed the keyword filter),
      -- analyzed (sent to the AI), already_analyzed (matched an earlier post), held (over the
      -- per-run cap; picked up next run).
      create table posts (
        source          text not null,
        external_id     text not null,
        source_channel  text,
        channel_key     text,
        url             text,
        author_name     text,
        post_text       text not null,
        posted_at       text,
        post_kind       text not null default 'post',
        outcome         text not null check (outcome in ('too_old', 'filtered', 'analyzed', 'already_analyzed', 'held')),
        filter_reason   text,
        lead_id         text,
        first_seen_at   text not null default ${NOW},
        last_seen_at    text not null default ${NOW},
        primary key (source, external_id)
      );
      create index posts_first_seen_idx on posts (first_seen_at);
      create index posts_outcome_idx on posts (outcome);
      create index posts_lead_idx on posts (lead_id);
      -- Posts analyzed before this table existed. (Ones the filter dropped weren't kept.)
      insert or ignore into posts (source, external_id, source_channel, url, author_name, post_text, posted_at,
                                   post_kind, outcome, lead_id, first_seen_at, last_seen_at)
        select source, external_id, source_channel, url, author_name, post_text, posted_at,
               post_kind, 'analyzed', id, created_at, created_at
        from leads;
    `,
  },
  {
    id: 10,
    name: "scan_runs",
    sql: `
      -- History of scans for the Runs tab: one row per scan, one per source within it.
      -- status: running, done, interrupted (the app stopped mid-scan).
      create table scan_runs (
        id           integer primary key autoincrement,
        trigger      text not null,
        status       text not null default 'running' check (status in ('running', 'done', 'interrupted')),
        started_at   text not null default ${NOW},
        finished_at  text,
        leads        integer not null default 0,
        notified     integer not null default 0
      );
      create index scan_runs_started_idx on scan_runs (started_at);
      -- status: running, ok, skipped (not set up / ran recently), error.
      create table source_runs (
        run_id       integer not null references scan_runs (id) on delete cascade,
        source_id    text not null,
        label        text not null,
        status       text not null default 'running' check (status in ('running', 'ok', 'skipped', 'error')),
        started_at   text not null default ${NOW},
        finished_at  text,
        fetched      integer not null default 0,
        matched      integer not null default 0,
        analyzed     integer not null default 0,
        leads        integer not null default 0,
        notified     integer not null default 0,
        message      text,
        primary key (run_id, source_id)
      );
    `,
  },
  {
    id: 11,
    name: "channel_post_dates",
    sql: `
      -- Post ids with trustworthy dates, per group: post ids grow with time within a group, so
      -- these date posts whose own timestamp couldn't be read or was misread. Pruned after 120 days.
      create table channel_post_dates (
        source       text not null,
        channel_key  text not null,
        post_id      text not null,
        posted_at    text not null,
        primary key (source, channel_key, post_id)
      );
      create index channel_post_dates_posted_idx on channel_post_dates (posted_at);
    `,
  },
  {
    id: 12,
    name: "lead_notifications",
    sql: `
      -- Every alert sent for a lead, with the provider's message reference (Discord message id,
      -- email Message-ID), so alerts can be found, cleaned up and not sent twice.
      -- removed_at: deleted from Discord / moved to the inbox's trash by the clean-up script.
      create table lead_notifications (
        id           integer primary key autoincrement,
        lead_id      text not null,
        channel      text not null,
        message_ref  text,
        sent_at      text not null default ${NOW},
        removed_at   text,
        unique (channel, message_ref)
      );
      create index lead_notifications_lead_idx on lead_notifications (lead_id);
    `,
  },
  {
    id: 13,
    name: "ops_problems",
    sql: `
      -- Problems posted to the Discord alerts channel (src/lib/ops-alerts.ts), kept across restarts
      -- so the "resolved" message still comes after the app restarts.
      create table ops_problems (
        key          text primary key,
        title        text not null,
        failures     integer not null default 0,
        alerted_at   text
      );
    `,
  },
  {
    id: 14,
    name: "travel_radius",
    sql: `
      -- Beyond the service radius, requests up to this distance still count as leads (scored a bit
      -- lower): places the business travels to for worthwhile jobs. 0 = no travel area.
      alter table business_settings add column travel_radius_miles integer not null default 0;
    `,
  },
  {
    id: 15,
    name: "audited_at",
    sql: `
      -- When a post's label was last checked in a manual database audit (null = never), so later
      -- audits only look at new posts. Separate from leads.reviewed_at (a review on the audit page).
      alter table posts add column audited_at text;
      alter table leads add column audited_at text;
    `,
  },
];

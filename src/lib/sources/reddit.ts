import "server-only";
import type { AutomatedLeadSource, RawPost } from "./types";
import { parseFeed } from "./rss";

/**
 * Public subreddit RSS feeds need no account. Use the OAuth API instead when
 * REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET are configured.
 */

const MAX_AGE_DAYS = 7;
const SUBREDDITS_PER_REQUEST = 10;
const hasApiCredentials = () => Boolean(process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET);

let token: { value: string; expiresAt: number } | null = null;

function userAgent() {
  const username = process.env.REDDIT_USERNAME || "unknown";
  return `web:leadscout:v0.1 (by /u/${username})`;
}

async function accessToken(): Promise<string> {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const credentials = Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString("base64");
  const res = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": userAgent(),
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Reddit auth failed (${res.status}). Check REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET.`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return token.value;
}

interface RedditPost {
  name: string;
  title: string;
  selftext: string;
  permalink: string;
  author: string;
  created_utc: number;
  subreddit_name_prefixed: string;
  removed_by_category?: string | null;
}

export const redditSource: AutomatedLeadSource = {
  id: "reddit",
  get label() {
    return hasApiCredentials() ? "Reddit (API)" : "Reddit (public RSS, no account)";
  },
  kind: "automated",
  minIntervalMinutes: 30,

  missingConfig(settings) {
    return settings.reddit_subreddits.length > 0 ? null : "Add subreddits on the Settings page.";
  },

  async scan({ settings }) {
    const auth = hasApiCredentials() ? await accessToken() : null;
    const cutoff = Date.now() / 1000 - MAX_AGE_DAYS * 24 * 60 * 60;
    const posts: RawPost[] = [];
    const warnings: string[] = [];
    let successfulFeeds = 0;
    const names = settings.reddit_subreddits.map((s) => s.replace(/^\/?r\//i, "").trim()).filter(Boolean);
    // Reddit serves several subreddits as one combined feed (r/a+b+c), so a whole list costs one
    // request instead of one each: one-per-subreddit got rate-limited (HTTP 429) after 2-3 feeds,
    // so the rest of the list was rarely read.
    const chunks: string[][] = [];
    for (let i = 0; i < names.length; i += SUBREDDITS_PER_REQUEST) chunks.push(names.slice(i, i + SUBREDDITS_PER_REQUEST));
    console.log(`[reddit] reading ${auth ? "OAuth API" : "public RSS feeds (no account)"}: r/${names.join(", r/")}`);

    for (const [index, chunk] of chunks.entries()) {
      const label = `r/${chunk.join("+")}`;
      const path = chunk.map(encodeURIComponent).join("+");
      if (!auth && index > 0) await new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        const url = auth
          ? `https://oauth.reddit.com/r/${path}/new?limit=100&raw_json=1`
          : `https://www.reddit.com/r/${path}/new/.rss?limit=100`;
        const res = await fetch(url, {
          headers: auth
            ? { Authorization: `Bearer ${auth}`, "User-Agent": userAgent() }
            : { "User-Agent": "LeadScout/0.1 (public feed reader)" },
          signal: AbortSignal.timeout(15000),
        });
        if (res.status === 429) {
          const message = `${label}: Reddit rate-limited this scan (HTTP 429); stopped requesting feeds. Try again later.`;
          console.log(`[reddit] ${message}`);
          warnings.push(message);
          break;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!auth) {
          const xml = await res.text();
          if (!/<(?:feed|rss)\b/i.test(xml)) throw new Error("Reddit returned a page instead of an RSS feed");
          const items = parseFeed(xml, url);
          const recent = items.filter((post) => post.postedAt && Date.parse(post.postedAt) / 1000 >= cutoff);
          posts.push(...recent.map((post) => {
            const id = post.url?.match(/\/comments\/([a-z0-9]+)(?:\/|$)/i)?.[1];
            // A combined feed mixes subreddits; each post's link says which one it's from.
            const subreddit = post.url?.match(/\/r\/([^/]+)\//i)?.[1];
            return { ...post, source: "reddit", channel: subreddit ? `r/${subreddit}` : label, externalId: id ? `t3_${id}` : post.externalId };
          }));
          successfulFeeds++;
          console.log(`[reddit] ${label}: ${items.length} public feed post(s), ${recent.length} from the last ${MAX_AGE_DAYS} days`);
          continue;
        }
        const body = (await res.json()) as { data: { children: { data: RedditPost }[] } };
        successfulFeeds++;
        const recent = body.data.children.filter(({ data: p }) => p.created_utc >= cutoff && !p.removed_by_category);
        console.log(`[reddit] ${label}: ${body.data.children.length} new post(s), ${recent.length} from the last ${MAX_AGE_DAYS} days`);
        for (const { data: post } of recent) {
          posts.push({
            source: "reddit",
            externalId: post.name,
            url: `https://www.reddit.com${post.permalink}`,
            text: [post.title, post.selftext].filter(Boolean).join("\n\n").slice(0, 4000),
            authorName: post.author,
            channel: post.subreddit_name_prefixed,
            postedAt: new Date(post.created_utc * 1000).toISOString(),
          });
        }
      } catch (err) {
        console.log(`[reddit] ${label}: FAILED ${err instanceof Error ? err.message : String(err)}`);
        warnings.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (successfulFeeds === 0 && warnings.length > 0) {
      throw new Error(warnings.join("; "));
    }
    return { posts, warnings };
  },
};

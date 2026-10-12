import { createHash } from "node:crypto";
import { contentHash, normalizePostText } from "@/lib/sources/normalize";

/**
 * Every key that identifies a post. Two posts from the same source are the same post if they
 * share any key. Stored in post_keys when a lead is saved (see db/leads.ts).
 */
export interface KeyedPost {
  source: string;
  externalId: string;
  text: string;
  url?: string | null;
  authorName?: string | null;
}

/** Text-prefix keys only kick in for posts at least this long, so short generic requests from different people stay separate. */
const PREFIX_CHARS = 120;
const MIN_PREFIX_WITH_AUTHOR = 40;
const MIN_PREFIX_WITHOUT_AUTHOR = 100;

const short = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);

/** The numeric Facebook post id in any of its URL forms (/posts/123, /permalink/123, story_fbid=123...). */
export function facebookPostId(url: string | null | undefined): string | null {
  if (!url) return null;
  const match =
    url.match(/\/(?:posts|permalink)\/(\d{5,})/) ??
    url.match(/[?&](?:story_fbid|multi_permalinks|fbid)=(\d{5,})/);
  return match?.[1] ?? null;
}

export function postKeys(post: KeyedPost): string[] {
  const keys = new Set<string>([`id:${post.externalId}`, `hash:${contentHash(post.text)}`]);

  if (post.source === "facebook") {
    const postId = facebookPostId(post.url) ?? facebookPostId(post.externalId);
    if (postId) keys.add(`fbpost:${postId}`);
  }

  const prefix = normalizePostText(post.text).slice(0, PREFIX_CHARS);
  const author = post.authorName?.trim().toLowerCase().replace(/\s+/g, " ");
  if (author && prefix.length >= MIN_PREFIX_WITH_AUTHOR) keys.add(`text:${short(`${author}|${prefix}`)}`);
  // Long posts also get an author-less key: one source may know the author and another not, and
  // 100+ identical characters is the same post (or a cross-post of it).
  if (prefix.length >= MIN_PREFIX_WITHOUT_AUTHOR) keys.add(`text:${short(`|${prefix}`)}`);

  return [...keys];
}

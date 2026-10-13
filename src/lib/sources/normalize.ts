import { phraseMatcher, type PhraseMatcher } from "@/lib/scanner/fuzzy";
import { createHash } from "node:crypto";

/**
 * Post text with case, whitespace, punctuation, and Facebook's truncation marker removed, so the
 * same post compares equal whether or not "See more" was expanded.
 */
export function normalizePostText(text: string): string {
  return text
    .replace(/(…|\.\.\.)?\s*see more\s*$/i, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Hash of the normalized post text. */
export function contentHash(text: string): string {
  return createHash("sha256").update(normalizePostText(text)).digest("hex").slice(0, 32);
}

// Query params that identify a Facebook post. Everything else (tracking, share ids) is dropped.
const FACEBOOK_ID_PARAMS = ["story_fbid", "fbid", "id", "multi_permalinks", "set", "v"];

/**
 * Canonical form of a Facebook post URL so the same post pasted from the app, mobile web,
 * or with tracking parameters is recognized as a duplicate.
 */
export function normalizeFacebookUrl(raw: string): string {
  const url = new URL(raw.trim());
  const host = url.hostname.toLowerCase().replace(/^(www|m|mbasic|web|touch)\./, "");
  const params = new URLSearchParams();
  for (const key of FACEBOOK_ID_PARAMS) {
    const value = url.searchParams.get(key);
    if (value) params.set(key, value);
  }
  const path =
    url.pathname
      .replace(/\/+$/, "")
      // Some links use /groups/<id>/permalink/<post>; the web uses /groups/<id>/posts/<post>.
      .replace(/^(\/groups\/[^/]+)\/permalink\//, "$1/posts/") || "/";
  const query = params.toString();
  return `https://${host}${path}${query ? `?${query}` : ""}`;
}

export function isFacebookUrl(raw: string): boolean {
  try {
    const host = new URL(raw.trim()).hostname.toLowerCase();
    return host === "fb.com" || host.endsWith(".fb.com") || host === "facebook.com" || host.endsWith(".facebook.com");
  } catch {
    return false;
  }
}

/**
 * Unwraps redirect links found in feeds: l.facebook.com links and Google's /url?url= links.
 * Returns the input unchanged if it isn't one.
 */
export function unwrapRedirect(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const host = url.hostname.toLowerCase();

  if (host.endsWith("google.com") && url.pathname === "/url") {
    return url.searchParams.get("url") ?? url.searchParams.get("q") ?? raw;
  }
  if (host === "l.facebook.com" || host === "lm.facebook.com") {
    return url.searchParams.get("u") ?? raw;
  }
  return raw;
}

/**
 * Case-insensitive, typo-tolerant matcher for the keyword list (see scanner/fuzzy.ts): "makup",
 * "MAKE-UP", "makeupartist" and "Hairstylest" all match. Null if there are no keywords.
 */
export function keywordMatcher(keywords: string[]): PhraseMatcher | null {
  const terms = keywords.map((k) => k.trim()).filter(Boolean);
  return terms.length ? phraseMatcher(terms) : null;
}

/** Strips HTML tags and decodes common entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

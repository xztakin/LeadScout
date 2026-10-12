import "server-only";
import { XMLParser } from "fast-xml-parser";
import { htmlToText, isFacebookUrl, normalizeFacebookUrl, unwrapRedirect } from "./normalize";
import type { AutomatedLeadSource, RawPost } from "./types";

/**
 * Polls RSS/Atom feeds listed in settings, e.g. Google Alerts delivered as an RSS feed
 * (google.com/alerts → Show options → Deliver to: RSS feed).
 */

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" });

type Node = Record<string, unknown> | string | undefined;

function text(node: unknown): string {
  if (node === undefined || node === null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return text(node[0]);
  if (typeof node === "object" && "#text" in node) return String((node as Record<string, unknown>)["#text"]);
  return "";
}

function list<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function atomLink(link: unknown): string {
  const links = list(link as Node | Node[]);
  const alternate = links.find((l) => typeof l === "object" && (!l["@_rel"] || l["@_rel"] === "alternate"));
  const chosen = alternate ?? links[0];
  return typeof chosen === "object" ? String(chosen["@_href"] ?? "") : text(chosen);
}

function sourceFor(url: string): string {
  if (isFacebookUrl(url)) return "facebook";
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host.endsWith("reddit.com")) return "reddit";
    return "web";
  } catch {
    return "web";
  }
}

/** Parses an RSS 2.0 or Atom document into posts. Exported for testing. */
export function parseFeed(xml: string, feedUrl: string): RawPost[] {
  const doc = parser.parse(xml);
  const posts: RawPost[] = [];

  if (doc.rss?.channel) {
    const channel = doc.rss.channel;
    const feedTitle = htmlToText(text(channel.title)) || feedUrl;
    for (const item of list(channel.item) as Record<string, unknown>[]) {
      posts.push(
        toPost({
          title: text(item.title),
          body: text(item.description) || text(item["content:encoded"]),
          link: text(item.link),
          id: text(item.guid),
          date: text(item.pubDate),
          feedTitle,
        }),
      );
    }
  } else if (doc.feed) {
    const feedTitle = htmlToText(text(doc.feed.title)) || feedUrl;
    for (const entry of list(doc.feed.entry) as Record<string, unknown>[]) {
      posts.push(
        toPost({
          title: text(entry.title),
          body: text(entry.content) || text(entry.summary),
          link: atomLink(entry.link),
          id: text(entry.id),
          date: text(entry.published) || text(entry.updated),
          feedTitle,
        }),
      );
    }
  }
  return posts.filter((post) => post.text.length > 0);
}

function toPost(item: { title: string; body: string; link: string; id: string; date: string; feedTitle: string }): RawPost {
  let url = item.link ? unwrapRedirect(item.link) : null;
  if (url && isFacebookUrl(url)) {
    try {
      url = normalizeFacebookUrl(url);
    } catch {
      // keep as is
    }
  }
  const title = htmlToText(item.title);
  const body = htmlToText(item.body);
  const date = item.date ? new Date(item.date) : null;
  return {
    source: url ? sourceFor(url) : "web",
    externalId: url || item.id || title,
    url,
    text: [title, body].filter(Boolean).join("\n\n").slice(0, 4000),
    channel: item.feedTitle.replace(/^Google Alert - /, "Google Alert: "),
    postedAt: date && !isNaN(date.getTime()) ? date.toISOString() : null,
  };
}

export const rssSource: AutomatedLeadSource = {
  id: "rss",
  label: "RSS / Google Alerts",
  kind: "automated",

  missingConfig(settings) {
    return settings.rss_feeds.length > 0 ? null : "Add feed URLs on the Settings page.";
  },

  async scan({ settings }) {
    const posts: RawPost[] = [];
    const warnings: string[] = [];
    for (const feedUrl of settings.rss_feeds) {
      try {
        const res = await fetch(feedUrl, {
          headers: { "User-Agent": "LeadScout/0.1 (+feed reader)" },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const items = parseFeed(await res.text(), feedUrl);
        console.log(`[rss] ${feedUrl}: ${items.length} item(s)${items.length === 0 ? " (feed is empty)" : ""}`);
        posts.push(...items);
      } catch (err) {
        console.log(`[rss] ${feedUrl}: FAILED ${err instanceof Error ? err.message : String(err)}`);
        warnings.push(`${feedUrl}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (posts.length === 0 && warnings.length === settings.rss_feeds.length) throw new Error(warnings.join("; "));
    return { posts, warnings };
  },
};

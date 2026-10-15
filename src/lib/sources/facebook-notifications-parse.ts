/**
 * Parses Facebook's notifications page (facebook.com/notifications) into group activity, e.g.
 *   "Unread Melissa Bone added a listing in Utah wedding planning: "NEW ARRIVALS! ..." 25m"
 * linking to /mp/n/?hoisted_items=…&notif_id=…&notif_t=group_activity, or a post notification
 * linking to /groups/<id>/posts/<id>/?notif_id=…. Pure functions (no browser), so they're testable.
 */

export interface NotificationLink {
  href: string;
  text: string;
}

export interface GroupNotification {
  /** Facebook's notification id (stable; used to skip ones already handled). */
  id: string;
  type: string;
  /** Group id or vanity name from the link, when the link names the group. */
  groupKey: string | null;
  /** Group name from the text ("… in GROUP: …"); may be cut short with "...". */
  groupName: string | null;
  author: string | null;
  /** The quoted preview, if any. */
  snippet: string | null;
  /** The link without Facebook's notification tracking parameters. */
  url: string;
  /** Approximate time of the activity, from "25m" / "3h" / "2d". */
  at: Date | null;
}

// Group notifications that aren't about new posts.
const NOT_POSTS = /approved|r2j|invite|request|admin|rules|welcome|join|member|badge|suggest|recommend/i;
const POST_LINK = /\/groups\/([^/?#]+)\/(?:posts|permalink)\/|[?&](?:multi_permalinks|story_fbid)=/;
const VERB = /\b(?:posted|shared|listed|added a listing|added a post|asked|created a poll|wrote|is (?:looking|asking|selling))\b/i;
const AGE_UNITS: Record<string, number> = { m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3, y: 365 * 86400e3 };

/** "25m" / "3h" / "2d" / "1w" at the end of a notification's text; "Just now" is now. */
export function notificationTime(text: string, now = new Date()): Date | null {
  if (/just now\s*$/i.test(text)) return now;
  const match = text.match(/(\d+)\s*([mhdwy])\s*$/i);
  return match ? new Date(now.getTime() - Number(match[1]) * AGE_UNITS[match[2].toLowerCase()]) : null;
}

export function parseGroupNotification(link: NotificationLink, now = new Date()): GroupNotification | null {
  let url: URL;
  try {
    url = new URL(link.href);
  } catch {
    return null;
  }
  const id = url.searchParams.get("notif_id");
  const type = url.searchParams.get("notif_t") ?? "";
  if (!id) return null;
  const postLink = link.href.match(POST_LINK);
  const text = link.text.replace(/\s+/g, " ").replace(/^Unread\s+/i, "").trim();
  if (!postLink && (!/group/i.test(type) || NOT_POSTS.test(type))) return null;
  if (!postLink && !VERB.test(text)) return null;

  // "<author> <verb> in <group>: "<snippet>" <age>" (the snippet and the colon are optional).
  const parts = text.match(/^(.*?)\s+(?:posted|shared|listed|added a listing|added a post|asked a question|created a poll|wrote)\b.*?\bin\s+(.+?)(?::\s*["“](.*?)["”]?\s*(?:\d+\s*[mhdwy]|just now)?\s*$|\.?\s*(?:\d+\s*[mhdwy]|just now)?\s*$)/i);
  const groupName = parts?.[2]?.trim().replace(/[.:]$/, "") || null;
  const snippet = parts?.[3]?.trim().replace(/\s*\.\.\.$/, "…") || null;

  for (const param of ["notif_id", "notif_t", "ref"]) url.searchParams.delete(param);
  const hoisted = url.pathname.startsWith("/mp/n/") ? url.searchParams.get("hoisted_items") : null;
  return {
    id,
    type,
    groupKey: postLink?.[1]?.toLowerCase() ?? url.pathname.match(/^\/groups\/([^/]+)/)?.[1]?.toLowerCase() ?? null,
    groupName,
    author: parts?.[1]?.trim() || null,
    snippet,
    url: hoisted ? `https://www.facebook.com/marketplace/item/${hoisted}/` : url.toString(),
    at: notificationTime(text, now),
  };
}

/**
 * Finds the configured group a notification is about: by the id in its link, else by name
 * ("Utah Wedding Bridal..." matches a group whose name starts with "Utah Wedding Bridal").
 */
export function matchGroup(
  notification: Pick<GroupNotification, "groupKey" | "groupName">,
  groups: { key: string; name: string | null }[],
): string | null {
  if (notification.groupKey) {
    const byKey = groups.find((g) => g.key === notification.groupKey);
    if (byKey) return byKey.key;
  }
  const name = notification.groupName?.toLowerCase();
  if (!name) return null;
  const truncated = /(\.\.\.|…)$/.test(name);
  const stem = name.replace(/(\.\.\.|…)$/, "").trim();
  const match = groups.find((g) => {
    const candidate = g.name?.toLowerCase().trim();
    return candidate && (truncated ? candidate.startsWith(stem) : candidate === stem);
  });
  return match?.key ?? null;
}

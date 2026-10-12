import { simpleParser } from "mailparser";
import { htmlToText, isFacebookUrl, normalizeFacebookUrl, unwrapRedirect } from "./normalize";
import type { RawPost } from "./types";

export function isFacebookSender(address: string): boolean {
  return /@(facebookmail\.com|facebook\.com)$/i.test(address.trim());
}

/** Notification snippets are lead candidates; account/security mail is never ingested. */
export async function parseFacebookNotification(source: Buffer, receivedAt: Date): Promise<RawPost | null> {
  const mail = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  if (!mail.from?.value.some((sender) => sender.address && isFacebookSender(sender.address))) return null;
  const subject = mail.subject ?? "";
  if (/security|password|log.?in|verification code|confirmation code|reset|recover|two.factor|sign.?in/i.test(subject)) return null;

  const html = typeof mail.html === "string" ? mail.html : "";
  const links = [
    ...Array.from(html.matchAll(/href\s*=\s*["']([^"']+)["']/gi), (match) => htmlToText(match[1])),
    ...(mail.text?.match(/https?:\/\/[^\s<>"']+/gi) ?? []),
  ];
  const postUrls = new Set<string>();
  for (const link of links) {
    const raw = unwrapRedirect(link);
    if (!isFacebookUrl(raw)) continue;
    let url = new URL(raw);
    // Facebook also wraps email links as /n/?groups%2F...%2Fpermalink%2F... .
    if (url.pathname === "/n/") {
      const path = [...url.searchParams.keys()].find((key) => /^\/?groups\//i.test(key));
      if (path) url = new URL(`https://www.facebook.com/${path.replace(/^\//, "")}`);
    }
    if (!/^\/groups\/[^/]+(?:\/|$)/i.test(url.pathname)) continue;
    const multiple = url.searchParams.get("multi_permalinks");
    if (multiple && /^\d+$/.test(multiple)) {
      const group = url.pathname.split("/")[2];
      postUrls.add(normalizeFacebookUrl(`https://www.facebook.com/groups/${group}/posts/${multiple}/`));
    } else if (/^\/groups\/[^/]+\/(posts|permalink)\/[^/]+\/?$/i.test(url.pathname)) {
      postUrls.add(normalizeFacebookUrl(url.toString()));
    }
  }
  // A digest with multiple posts cannot safely attribute one snippet to one post.
  if (postUrls.size !== 1) return null;
  const url = [...postUrls][0];
  const body = (html ? htmlToText(html) : mail.text ?? "")
    .split(/\b(?:This message was sent to|Unsubscribe|Manage (?:your )?(?:notification|email)|Update your email preferences)\b/i)[0]
    .trim();
  if (body.length < 10) return null;
  const group = new URL(url).pathname.split("/")[2];
  const groupName = subject.match(/\b(?:posted(?: something)?|wrote|shared a post) in (.+?)[.!]?$/i)?.[1];
  const authorName = subject.match(/^(.+?)\s+(?:posted|wrote|shared)\b/i)?.[1] ?? null;
  return {
    source: "facebook",
    externalId: url,
    url,
    text: `[Facebook email notification; the post may be truncated]\n${subject}\n\n${body}`.slice(0, 4000),
    channel: groupName ?? `Facebook group ${group}`,
    authorName,
    // Mail delivery is the observable date, not a claimed original post date.
    postedAt: receivedAt.toISOString(),
  };
}

import "server-only";
import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { listFacebookGroupSkips } from "@/lib/db/facebook-group-skips";
import { facebookGroupId } from "./facebook-group-id";
import { isFacebookSender, parseFacebookNotification } from "./facebook-email-parser";
import type { AutomatedLeadSource, ScanResult } from "./types";

interface EmailConfig {
  host: string;
  port: number;
  email: string;
  password: string;
  mailbox: string;
}
export type MailClient = Pick<ImapFlow, "connect" | "mailboxOpen" | "search" | "fetchOne" | "logout" | "close">;
const MAX_MESSAGES = 100;
const MAX_MESSAGE_BYTES = 1_000_000;
const LOOKBACK_DAYS = 14;

export function emailConfig(): EmailConfig | null {
  const email = process.env.IMAP_EMAIL?.trim();
  const password = process.env.IMAP_PASSWORD;
  if (!email || !password) return null;
  const port = Number(process.env.IMAP_PORT || 993);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("IMAP_PORT must be a valid port number.");
  return { host: process.env.IMAP_HOST?.trim() || "imap.hostinger.com", port, email, password, mailbox: process.env.IMAP_MAILBOX?.trim() || "INBOX" };
}

export function newClient(config: EmailConfig): MailClient {
  const client = new ImapFlow({
    host: config.host, port: config.port, secure: true,
    auth: { user: config.email, pass: config.password },
    logger: false, disableAutoIdle: true,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  // Operations reject on connection errors; don't expose raw protocol/auth logs.
  client.on("error", () => {});
  return client;
}

/** UID cursor is committed by the scanner only after all candidate leads are processed. */
export async function collectFacebookEmails(
  config: EmailConfig, cursor: unknown, skippedGroupIds: Set<string>, client: MailClient = newClient(config),
): Promise<ScanResult> {
  const account = createHash("sha256").update(JSON.stringify([config.host, config.port, config.email.toLowerCase(), config.mailbox])).digest("hex");
  try {
    await client.connect();
    const mailbox = await client.mailboxOpen(config.mailbox, { readOnly: true });
    const uidValidity = String(mailbox.uidValidity);
    const saved = cursor && typeof cursor === "object" ? cursor as Record<string, unknown> : {};
    let lastUid = saved.account === account && saved.uidValidity === uidValidity && Number.isSafeInteger(saved.lastUid) && Number(saved.lastUid) >= 0
      ? Number(saved.lastUid) : 0;
    const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
    const found = await client.search({ since: cutoff, or: [{ from: "facebookmail.com" }, { from: "facebook.com" }], ...(lastUid ? { uid: `${lastUid + 1}:*` } : {}) }, { uid: true });
    if (!Array.isArray(found)) throw new Error("IMAP search failed");
    const uids = found.filter((uid) => uid > lastUid).sort((a, b) => a - b);
    const posts: ScanResult["posts"] = [];
    const warnings: string[] = [];
    for (const uid of uids.slice(0, MAX_MESSAGES)) {
      const metadata = await client.fetchOne(uid, { envelope: true, internalDate: true, size: true }, { uid: true });
      if (!metadata) { lastUid = uid; continue; } // deleted between search and fetch
      const date = metadata.internalDate instanceof Date ? metadata.internalDate : null;
      const sender = metadata.envelope?.from?.some((from) => from.address && isFacebookSender(from.address));
      if (!sender || !date || date < cutoff) { lastUid = uid; continue; }
      if (!metadata.size || metadata.size > MAX_MESSAGE_BYTES) {
        warnings.push(`Skipped oversized notification (UID ${uid}).`);
        lastUid = uid;
        continue;
      }
      const message = await client.fetchOne(uid, { source: true }, { uid: true });
      if (!message || !message.source) throw new Error("IMAP message could not be fetched");
      if (message.source.length > MAX_MESSAGE_BYTES) throw new Error("IMAP message exceeded size limit");
      const post = await parseFacebookNotification(message.source, date);
      if (post?.url && !skippedGroupIds.has(facebookGroupId(post.url))) posts.push(post);
      lastUid = uid;
    }
    if (uids.length > MAX_MESSAGES) warnings.push(`${uids.length - MAX_MESSAGES} more notifications queued for the next scan.`);
    console.log(`[facebook-email] checked ${Math.min(uids.length, MAX_MESSAGES)} email(s), found ${posts.length} group-post notification(s)`);
    return { posts, warnings, cursor: { account, uidValidity, lastUid } };
  } catch {
    throw new Error("Facebook email backup could not read the mailbox. Check IMAP_HOST, IMAP_PORT, IMAP_EMAIL, IMAP_PASSWORD, and IMAP_MAILBOX.");
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export const facebookEmailSource: AutomatedLeadSource = {
  id: "facebook-email",
  label: "Facebook email backup (IMAP)",
  kind: "automated",
  minIntervalMinutes: 5,
  missingConfig() {
    if (process.env.IMAP_ENABLED !== "true") return "Off. Set IMAP_ENABLED=true to read Facebook notification emails.";
    return emailConfig() ? null : "Set IMAP_EMAIL and IMAP_PASSWORD (your mailbox password).";
  },
  async scan({ cursor }) {
    const config = emailConfig();
    if (!config) throw new Error("Set IMAP_EMAIL and IMAP_PASSWORD.");
    return collectFacebookEmails(config, cursor, new Set(listFacebookGroupSkips().map((group) => group.group_id)));
  },
};

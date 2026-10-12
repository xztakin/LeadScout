import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import { simpleParser } from "mailparser";
import { emailConfig, newClient, type MailClient } from "./facebook-email";
import { isFacebookSender } from "./facebook-email-parser";
import { htmlToText } from "./normalize";

/** Returns only an unambiguous login code addressed to this Facebook account. */
export async function parseFacebookLoginCode(source: Buffer, recipient: string): Promise<string | null> {
  const mail = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  if (!mail.from?.value.some((sender) => sender.address && isFacebookSender(sender.address))) return null;
  const to = [mail.to ?? []].flat().flatMap((entry) => entry.value);
  if (!to.some((entry) => entry.address?.toLowerCase() === recipient.toLowerCase())) return null;
  const subject = mail.subject ?? "";
  const body = mail.text || (typeof mail.html === "string" ? htmlToText(mail.html) : "");
  const text = `${subject}\n${body}`;
  if (/reset.{0,30}password|password.{0,30}reset|confirm your email|verify your email|sign.?up|registration/i.test(text)) return null;
  if (!/log.?in|sign.?in|two.factor|authentication|security code/i.test(text) || !/code/i.test(text)) return null;
  const codes = new Set(text.match(/\b(?:\d{6}|\d{8})\b/g) ?? []);
  return codes.size === 1 ? [...codes][0] : null;
}

/** Read-only polling: codes never enter source cursors, lead storage, or logs. */
export async function waitForFacebookEmailCode(
  requestedAt: Date, recipient: string,
  options: { client?: MailClient; timeoutMs?: number; pollMs?: number; signal?: AbortSignal } = {},
): Promise<string | null> {
  if (options.signal?.aborted) return null;
  const config = emailConfig();
  if (!config) throw new Error("Set IMAP_EMAIL and IMAP_PASSWORD to retrieve Facebook email login codes.");
  const client = options.client ?? newClient(config);
  const deadline = Date.now() + (options.timeoutMs ?? 90_000);
  const checked = new Set<number>();
  try {
    await client.connect();
    await client.mailboxOpen(config.mailbox, { readOnly: true });
    do {
      if (options.signal?.aborted) return null;
      const found = await client.search({ since: requestedAt, or: [{ from: "facebookmail.com" }, { from: "facebook.com" }] }, { uid: true });
      if (!Array.isArray(found)) throw new Error("IMAP search failed");
      for (const uid of [...found].sort((a, b) => b - a).slice(0, 20)) {
        if (options.signal?.aborted) return null;
        if (checked.has(uid)) continue;
        const metadata = await client.fetchOne(uid, { internalDate: true, size: true, envelope: true }, { uid: true });
        if (!metadata || !(metadata.internalDate instanceof Date) || metadata.internalDate < requestedAt) { checked.add(uid); continue; }
        if (!metadata.size || metadata.size > 1_000_000) { checked.add(uid); continue; }
        if (!metadata.envelope?.from?.some((from) => from.address && isFacebookSender(from.address))) { checked.add(uid); continue; }
        const message = await client.fetchOne(uid, { source: true }, { uid: true });
        if (!message || !message.source) throw new Error("IMAP message could not be fetched");
        if (message.source.length > 1_000_000) throw new Error("IMAP message exceeded size limit");
        const code = await parseFacebookLoginCode(message.source, recipient);
        checked.add(uid);
        if (code && !options.signal?.aborted) return code;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      await delay(Math.min(options.pollMs ?? 5000, remaining), undefined, { signal: options.signal });
    } while (Date.now() < deadline);
    return null;
  } catch {
    if (options.signal?.aborted) return null;
    throw new Error("Could not retrieve Facebook email login code. Check the Hostinger IMAP settings or enter the code manually.");
  } finally {
    await client.logout().catch(() => client.close());
  }
}

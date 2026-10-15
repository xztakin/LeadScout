// Cleans up old lead alerts in the email inbox and the Discord channel, records which leads have
// an alert, and sends alerts for good current leads that don't have one.
//
// Usage: npm run notifications:cleanup                  (dry run: shows what it would do, changes nothing)
//        npm run notifications:cleanup -- --apply       (do it)
//        npm run notifications:cleanup -- --apply --no-send   (clean up only)
//        npm run notifications:cleanup -- --only email  (or --only discord)
//
// An alert is kept when its lead is still worth acting on: still in LeadScout, judged a lead, not
// dismissed, event not passed, and (if you haven't responded yet) posted in the last
// SCAN_MAX_AGE_DAYS (default 7) days. Otherwise it's removed, as are older duplicates of the same
// lead. Removed emails go to the inbox's Trash (recoverable); removed Discord messages are deleted.
//
// Needs, besides what alerts already use:
//   Email:   NOTIFY_INBOX_PASSWORD (the password of the inbox alerts go to, NOTIFY_EMAIL_TO).
//            NOTIFY_INBOX_EMAIL / NOTIFY_INBOX_HOST if the login or server differ (default: NOTIFY_EMAIL_TO, IMAP_HOST).
//   Discord: the bot alerts already use (DISCORD_BOT_TOKEN + DISCORD_CHANNEL_ID), with Read Message
//            History, and Manage Messages to delete alerts posted by the old webhook.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { eventHasPassed } from "@/lib/ai/event-dates";
import { db } from "@/lib/db/client";
import { recordNotification, markNotificationRemoved } from "@/lib/db/notifications";
import { getLead } from "@/lib/db/leads";
import { getSettings } from "@/lib/db/settings";
import { emailConfig } from "@/lib/notifications/providers";
import { notifyLead } from "@/lib/notifications";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const send = !args.includes("--no-send");
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const lookbackDays = Number(process.env.SCAN_MAX_AGE_DAYS) || 7;
const settings = await getSettings();

// --- Which leads deserve an alert -------------------------------------------------------------
interface LeadRow {
  id: string; url: string | null; external_id: string; post_text: string; summary: string | null; posted_at: string | null;
  created_at: string; event_date_iso: string | null; status: string; is_legitimate: number; lead_score: number;
  review: string | null;
}
const leads = db().prepare("select id, url, external_id, post_text, summary, posted_at, created_at, event_date_iso, status, is_legitimate, lead_score, review from leads").all() as LeadRow[];
const normalizeUrl = (url: string) =>
  url.toLowerCase().replace(/^https?:\/\/(www\.|m\.)?/, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
const byUrl = new Map<string, LeadRow>();
for (const lead of leads) for (const u of [lead.url, lead.external_id]) if (u && /^https?:/.test(u)) byUrl.set(normalizeUrl(u), lead);

/** Why an alert for this lead should go, or null to keep it. */
function removalReason(lead: LeadRow | undefined): string | null {
  if (!lead) return "lead no longer in LeadScout (cleared or expired)";
  if (!lead.is_legitimate) return "not a lead";
  if (lead.status === "dismissed") return "dismissed";
  if (eventHasPassed(lead.post_text, lead.event_date_iso, lead.posted_at)) return "event date has passed";
  const posted = Date.parse(lead.posted_at ?? lead.created_at);
  if (lead.status === "new" && posted < Date.now() - lookbackDays * 86400000) return `posted over ${lookbackDays} days ago`;
  return null;
}

/**
 * Good current leads that should have an alert. Rejections you corrected to leads count whatever their
 * score (a correction only raises the score to the dashboard minimum, below the alert threshold).
 */
const confirmedByYou = (l: LeadRow) => l.review === "wrong" && l.is_legitimate === 1;
const alertable = leads.filter(
  (l) => l.status === "new" && (l.lead_score >= settings.notify_threshold || confirmedByYou(l)) && removalReason(l) === null,
);

interface Alert { ref: string; date: string; url: string | null; lead?: LeadRow; reason: string | null }

/** Marks older alerts for the same lead as duplicates (keeps the newest). */
function decide(alerts: Alert[]) {
  for (const a of alerts) a.reason = removalReason(a.lead);
  const newest = new Map<string, Alert>();
  for (const a of alerts) {
    if (a.reason || !a.lead) continue;
    const current = newest.get(a.lead.id);
    if (!current || a.date > current.date) newest.set(a.lead.id, a);
  }
  for (const a of alerts) if (!a.reason && a.lead && newest.get(a.lead.id) !== a) a.reason = "duplicate of a newer alert";
}

function report(channel: string, alerts: Alert[], missing: LeadRow[]) {
  const kept = alerts.filter((a) => !a.reason);
  const reasons = new Map<string, number>();
  for (const a of alerts) if (a.reason) reasons.set(a.reason, (reasons.get(a.reason) ?? 0) + 1);
  console.log(`\n${channel}: ${alerts.length} alert(s) found → keep ${kept.length}, remove ${alerts.length - kept.length}`);
  for (const [reason, n] of reasons) console.log(`  remove ${String(n).padStart(3)}: ${reason}`);
  console.log(`  ${send ? (apply ? "sending" : "would send") : "not sending (--no-send)"} ${missing.length} good lead(s) with no alert here`);
  for (const l of missing.slice(0, 15)) console.log(`    [${l.lead_score}] ${(l.summary ?? l.post_text).replace(/\s+/g, " ").slice(0, 90)}`);
}

async function sendMissing(channel: string, missing: LeadRow[]) {
  if (!apply || !send) return;
  let sent = 0;
  for (const row of missing.sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const lead = await getLead(row.id);
    if (lead && (await notifyLead(lead, [channel]))) sent++;
    await new Promise((r) => setTimeout(r, 1200)); // stay under Discord's / the mail server's rate limits
  }
  console.log(`  sent ${sent}/${missing.length}`);
}

// --- Email ------------------------------------------------------------------------------------
async function cleanEmail() {
  const config = emailConfig();
  const password = process.env.NOTIFY_INBOX_PASSWORD;
  if (!config) return console.log("\nemail: alerts aren't set up (NOTIFY_EMAIL_TO / IMAP_*); skipping");
  if (!password) return console.log(`\nemail: set NOTIFY_INBOX_PASSWORD (the password for ${config.to}) to clean up that inbox; skipping`);
  const client = new ImapFlow({
    host: process.env.NOTIFY_INBOX_HOST || process.env.IMAP_HOST || config.host.replace(/^smtp\./, "imap."),
    port: Number(process.env.NOTIFY_INBOX_PORT || 993),
    secure: true,
    auth: { user: process.env.NOTIFY_INBOX_EMAIL || config.to, pass: password },
    logger: false,
  });
  await client.connect();
  const alerts: (Alert & { folder: string; uid: number; messageId: string })[] = [];
  try {
    // Alerts may be filed by a mail rule (e.g. a "LeadScout" folder) or caught as junk: look in
    // every folder except Trash, Sent and Drafts.
    const boxes = await client.list();
    const skip = new Set(["\\Trash", "\\Sent", "\\Drafts"]);
    const folders = boxes.filter((b) => !skip.has(b.specialUse ?? "") && !b.flags?.has("\\Noselect"));
    for (const box of folders) {
      const lock = await client.getMailboxLock(box.path);
      try {
        const uids = (await client.search({ from: config.from, subject: "New lead (" }, { uid: true })) || [];
        for (const uid of uids) {
          const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const url = (parsed.text ?? "").match(/^Post: (\S+)/m)?.[1] ?? null;
          const messageId = parsed.messageId ?? `${box.path}:${uid}`;
          alerts.push({ folder: box.path, uid, messageId, ref: messageId, date: (parsed.date ?? new Date(0)).toISOString(), url, lead: url ? byUrl.get(normalizeUrl(url)) : undefined, reason: null });
        }
      } finally {
        lock.release();
      }
    }
    decide(alerts);
    const present = new Set(alerts.filter((a) => !a.reason && a.lead).map((a) => a.lead!.id));
    const missing = alertable.filter((l) => !present.has(l.id));
    const junk = boxes.find((b) => b.specialUse === "\\Junk")?.path;
    // Where alerts normally go: the non-junk folder holding the most of them (a mail rule's folder), else the inbox.
    const counts = new Map<string, number>();
    for (const a of alerts) if (a.folder !== junk) counts.set(a.folder, (counts.get(a.folder) ?? 0) + 1);
    const home = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "INBOX";
    const rescue = alerts.filter((a) => !a.reason && a.folder === junk);
    report(`email (${config.to})`, alerts, missing);
    const byFolder = new Map<string, number>();
    for (const a of alerts) byFolder.set(a.folder, (byFolder.get(a.folder) ?? 0) + 1);
    console.log(`  found in: ${[...byFolder].map(([f, n]) => `${f} ${n}`).join(", ")}`);
    if (rescue.length) console.log(`  ${apply ? "moving" : "would move"} ${rescue.length} good alert(s) out of ${junk} into ${home}`);
    if (!apply) return;

    const trash = boxes.find((b) => b.specialUse === "\\Trash")?.path ?? boxes.find((b) => /trash|deleted/i.test(b.path))?.path;
    const remove = alerts.filter((a) => a.reason);
    for (const folder of new Set(remove.map((a) => a.folder))) {
      const uids = remove.filter((a) => a.folder === folder).map((a) => a.uid).join(",");
      const lock = await client.getMailboxLock(folder);
      try {
        if (trash) await client.messageMove(uids, trash, { uid: true });
        else await client.messageFlagsAdd(uids, ["\\Deleted"], { uid: true });
      } finally {
        lock.release();
      }
    }
    for (const a of remove) markNotificationRemoved("email", a.messageId);
    if (remove.length) console.log(`  moved ${remove.length} alert(s) to ${trash ?? "deleted (no Trash folder found)"}`);
    if (rescue.length && junk) {
      const lock = await client.getMailboxLock(junk);
      try {
        await client.messageMove(rescue.map((a) => a.uid).join(","), home, { uid: true });
      } finally {
        lock.release();
      }
      console.log(`  moved ${rescue.length} good alert(s) from ${junk} to ${home}`);
    }
    for (const a of alerts) if (!a.reason && a.lead) recordNotification(a.lead.id, "email", a.messageId, a.date);
  } finally {
    await client.logout().catch(() => {});
  }
  const present = new Set(alerts.filter((a) => !a.reason && a.lead).map((a) => a.lead!.id));
  await sendMissing("email", alertable.filter((l) => !present.has(l.id)));
}

// --- Discord ----------------------------------------------------------------------------------
async function discordFetch(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, init);
    if (res.status !== 429) return res;
    const retry = Number((await res.json().catch(() => ({}))).retry_after ?? 1);
    await new Promise((r) => setTimeout(r, Math.min(retry, 10) * 1000 + 100));
  }
  throw new Error(`Discord kept rate-limiting ${url.replace(/\/webhooks\/.*/, "/webhooks/…")}`);
}

async function cleanDiscord() {
  const bot = process.env.DISCORD_BOT_TOKEN;
  const channel = process.env.DISCORD_CHANNEL_ID;
  if (!bot || !channel) return console.log("\ndiscord: set DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID; skipping");
  const auth = { Authorization: `Bot ${bot}` };
  const api = "https://discord.com/api/v10";
  const me = (await (await discordFetch(`${api}/users/@me`, { headers: auth })).json()) as { id: string };
  const alerts: Alert[] = [];
  let before: string | undefined;
  for (;;) {
    const res = await discordFetch(`${api}/channels/${channel}/messages?limit=100${before ? `&before=${before}` : ""}`, { headers: auth });
    if (!res.ok) throw new Error(`Discord: couldn't read the channel (${res.status}). Does the bot have View Channel and Read Message History there?`);
    const page = (await res.json()) as { id: string; timestamp: string; webhook_id?: string; author: { id: string }; embeds?: { url?: string; title?: string }[] }[];
    for (const m of page) {
      // Alerts are posted by this bot, or (before the switch to a bot) by a webhook.
      if (m.author.id !== me.id && !m.webhook_id) continue;
      const embed = m.embeds?.[0];
      if (!embed?.title?.startsWith("Lead score")) continue; // test messages and anything else stay
      const url = embed.url ?? null;
      alerts.push({ ref: m.id, date: m.timestamp, url, lead: url ? byUrl.get(normalizeUrl(url)) : undefined, reason: null });
    }
    if (page.length < 100) break;
    before = page[page.length - 1].id;
  }
  decide(alerts);
  const present = new Set(alerts.filter((a) => !a.reason && a.lead).map((a) => a.lead!.id));
  const missing = alertable.filter((l) => !present.has(l.id));
  report("discord", alerts, missing);
  if (!apply) return;

  let removed = 0;
  let forbidden = 0;
  for (const a of alerts.filter((x) => x.reason)) {
    const res = await discordFetch(`${api}/channels/${channel}/messages/${a.ref}`, { method: "DELETE", headers: auth });
    if (res.ok || res.status === 404) {
      removed++;
      markNotificationRemoved("discord", a.ref);
    } else if (res.status === 403) forbidden++;
  }
  console.log(`  deleted ${removed} message(s)`);
  if (forbidden) console.log(`  ${forbidden} couldn't be deleted: old webhook alerts need the bot to have Manage Messages in the channel`);
  for (const a of alerts) if (!a.reason && a.lead) recordNotification(a.lead.id, "discord", a.ref, a.date);
  await sendMissing("discord", missing);
}

console.log(`${apply ? "APPLYING" : "DRY RUN (add --apply to make changes)"} · ${leads.length} leads in LeadScout, ${alertable.length} good current leads (score ≥ ${settings.notify_threshold})`);
if (!only || only === "email") await cleanEmail().catch((err) => console.error("\nemail: FAILED", err instanceof Error ? err.message : err));
if (!only || only === "discord") await cleanDiscord().catch((err) => console.error("\ndiscord: FAILED", err instanceof Error ? err.message : err));

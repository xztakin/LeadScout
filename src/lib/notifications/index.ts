import "server-only";
import { exactDate, partialDateLabel } from "@/lib/event-date";
import type { BusinessSettings, Lead } from "@/lib/types";
import { recordNotification } from "@/lib/db/notifications";
import { reportProblem, reportRecovered } from "@/lib/ops-alerts";
import { consoleNotifier, discordNotifier, telegramNotifier, emailConfig, emailNotifier } from "./providers";
import type { LeadNotification, Notifier } from "./types";

/**
 * Notifiers enabled by NOTIFY_PROVIDERS (comma-separated, e.g. "console,discord").
 * If it's unset, every provider whose credentials are present is enabled.
 * Providers missing their credentials are skipped with a warning.
 */
export function enabledNotifiers(): Notifier[] {
  const configured = process.env.NOTIFY_PROVIDERS?.trim();
  const ids = configured
    ? configured
        .split(",")
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean)
    : [
        process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_CHANNEL_ID && "discord",
        process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID && "telegram",
        emailConfig() && "email",
      ].filter((id): id is string => Boolean(id));

  const notifiers: Notifier[] = [];
  for (const id of ids) {
    if (id === "console") {
      notifiers.push(consoleNotifier);
    } else if (id === "discord" && process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_CHANNEL_ID) {
      notifiers.push(discordNotifier(process.env.DISCORD_BOT_TOKEN, process.env.DISCORD_CHANNEL_ID));
    } else if (id === "telegram" && process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      notifiers.push(telegramNotifier(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID));
    } else if (id === "email" && emailConfig()) {
      notifiers.push(emailNotifier(emailConfig()!));
    } else {
      console.warn(`[notifications] Provider "${id}" is unknown or missing credentials; skipping.`);
    }
  }
  return notifiers;
}

export function shouldNotify(lead: Lead, settings: BusinessSettings): boolean {
  return lead.is_legitimate && lead.lead_score >= settings.notify_threshold;
}

/**
 * Sends the lead to every enabled provider (or only `channels`), and records each alert sent.
 * Returns true if at least one succeeded; never throws.
 */
export async function notifyLead(lead: Lead, channels?: string[]): Promise<boolean> {
  const results = await sendToAll(leadNotification(lead), channels);
  for (const result of results) {
    if (result.ok && result.provider !== "console") {
      try {
        recordNotification(lead.id, result.provider, result.ref ?? null);
      } catch (err) {
        console.error("[notifications] couldn't record the alert:", err);
      }
    }
  }
  return results.some((result) => result.ok);
}

function leadNotification(lead: Lead): LeadNotification {
  return {
    leadId: lead.id,
    score: lead.lead_score,
    summary: lead.summary ?? "",
    postExcerpt: lead.post_text.length > 280 ? `${lead.post_text.slice(0, 277)}...` : lead.post_text,
    suggestedResponse: lead.ai_response,
    postUrl: lead.url,
    location: lead.location?.trim() || null,
    when: leadWhen(lead),
    source: lead.source_channel ? `${lead.source} (${lead.source_channel})` : lead.source,
  };
}

/** "Sat, Aug 7th 2027" from 2027-08-07. Exported for testing. */
export function formatEventDay(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const day = date.getUTCDate();
  const suffix = day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th";
  const weekday = date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const month = date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return `${weekday}, ${month} ${day}${suffix} ${date.getUTCFullYear()}`;
}

/**
 * When the event is: the exact date in one format ("Sat, Aug 7th 2027") plus the time of day if
 * the post gives one; the post's own wording only when there's no exact date ("next spring").
 */
function leadWhen(lead: Lead): string | null {
  const iso = exactDate(lead.event_date_iso);
  const date = iso ? formatEventDay(iso) : lead.event_date?.trim() || partialDateLabel(lead.event_date_iso) || "";
  // The time of day, kept in the stored analysis (posts analyzed before it existed don't have it).
  const time = ((lead.analysis as { event_time?: string | null } | null)?.event_time ?? "").trim();
  const when = [date, time && !date.toLowerCase().includes(time.toLowerCase()) ? time : ""].filter(Boolean).join(", ");
  return when || null;
}

export interface SendResult {
  provider: string;
  ok: boolean;
  error?: string;
  /** The provider's reference to the message sent (Discord message id, email Message-ID). */
  ref?: string;
}

/** Sends a sample lead to every enabled provider so the setup can be checked from the Settings page. */
export function sendTestNotification(): Promise<SendResult[]> {
  return sendToAll({
    leadId: "test",
    score: 88,
    summary: "Test notification: bride looking for makeup for herself and 4 bridesmaids in Lehi",
    postExcerpt:
      "Hi all! Looking for a makeup artist for my wedding on June 14 in Lehi, me + 4 bridesmaids. Any recommendations?",
    suggestedResponse: "This is where the suggested reply goes. If you can read this, Discord notifications work.",
    postUrl: null,
    location: "Lehi",
    when: "June 14",
    source: "LeadScout test",
  });
}

async function sendToAll(notification: LeadNotification, channels?: string[]): Promise<SendResult[]> {
  const notifiers = enabledNotifiers().filter((n) => !channels || channels.includes(n.id));
  const settled = await Promise.allSettled(notifiers.map((notifier) => notifier.send(notification)));
  return settled.map((result, i) => {
    if (result.status === "fulfilled") {
      reportRecovered(`notify:${notifiers[i].id}`, `${notifiers[i].id} lead alerts are being delivered again`);
      return { provider: notifiers[i].id, ok: true, ref: result.value || undefined };
    }
    console.error(`[notifications] ${notifiers[i].id} failed:`, result.reason);
    const error = result.reason instanceof Error ? result.reason.message : String(result.reason);
    reportProblem(`notify:${notifiers[i].id}`, `A lead alert couldn't be sent by ${notifiers[i].id}`, `${notification.summary}\n${error}`);
    return { provider: notifiers[i].id, ok: false, error };
  });
}

export type { LeadNotification, Notifier } from "./types";

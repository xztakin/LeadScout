import nodemailer from "nodemailer";
import { formatNotification, type LeadNotification, type Notifier } from "./types";

export const consoleNotifier: Notifier = {
  id: "console",
  async send(n) {
    console.log(`\n[LeadScout] ${formatNotification(n)}\n`);
  },
};

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** Builds a Discord message with the lead as an embed. */
export function discordPayload(n: LeadNotification) {
  const fields = [
    n.location && { name: "Where", value: truncate(n.location, 200), inline: true },
    n.when && { name: "When", value: truncate(n.when, 200), inline: true },
    { name: "Post", value: truncate(n.postExcerpt, 1024) },
    // A code block makes the reply easy to copy exactly, including on mobile.
    n.suggestedResponse && { name: "Suggested response", value: `\`\`\`\n${truncate(n.suggestedResponse, 1000)}\n\`\`\`` },
    n.postUrl && { name: "Original post", value: truncate(n.postUrl, 1024) },
  ].filter(Boolean);

  return {
    // Post text comes from strangers; never let "@everyone" or role mentions in it ping the server.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: truncate(`Lead score ${n.score}: ${n.summary || "New lead"}`, 256),
        url: n.postUrl ?? undefined,
        description: `From ${truncate(n.source, 200)}`,
        color: n.score >= 85 ? 0x059669 : n.score >= 70 ? 0x10b981 : 0xf59e0b,
        fields,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/**
 * Posts to a Discord channel as a bot (DISCORD_BOT_TOKEN + DISCORD_CHANNEL_ID). The same bot reads
 * and deletes past alerts for `npm run notifications:cleanup`.
 */
export function discordNotifier(botToken: string, channelId: string): Notifier {
  return {
    id: "discord",
    async send(n) {
      const body = JSON.stringify(discordPayload(n));
      const post = () =>
        fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bot ${botToken}` },
          body,
        });

      let res = await post();
      if (res.status === 429) {
        // Rate limited: wait as long as Discord asks (capped) and try once more.
        const retryAfter = Number((await res.json().catch(() => ({}))).retry_after ?? 1);
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter, 10) * 1000));
        res = await post();
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        const hint = res.status === 403 ? " (does the bot have View Channel, Send Messages and Embed Links in that channel?)" : "";
        throw new Error(`Discord failed (${res.status})${hint}: ${truncate(detail, 300)}`);
      }
      // The message id lets the clean-up script find and delete it later.
      const message = (await res.json().catch(() => null)) as { id?: string } | null;
      return message?.id;
    },
  };
}

/** Sends a Telegram message via a bot (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID). */
export function telegramNotifier(botToken: string, chatId: string): Notifier {
  return {
    id: "telegram",
    async send(n) {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: formatNotification(n), disable_web_page_preview: true }),
      });
      if (!res.ok) throw new Error(`Telegram sendMessage failed: ${res.status}`);
    },
  };
}

export interface EmailConfig {
  to: string;
  from: string;
  host: string;
  port: number;
  user: string;
  pass: string;
}

/**
 * Email alerts go to NOTIFY_EMAIL_TO. Outgoing mail (SMTP) settings default to the mailbox used for
 * reading emails (IMAP_EMAIL / IMAP_PASSWORD, with imap.<host> → smtp.<host>, port 465), so a
 * Hostinger mailbox works with no extra setup. Override with SMTP_HOST / SMTP_PORT / SMTP_USER /
 * SMTP_PASSWORD / NOTIFY_EMAIL_FROM. Returns null if anything required is missing.
 */
export function emailConfig(env: NodeJS.ProcessEnv = process.env): EmailConfig | null {
  const to = env.NOTIFY_EMAIL_TO?.trim();
  const host = env.SMTP_HOST?.trim() || env.IMAP_HOST?.trim().replace(/^imap\./i, "smtp.");
  const user = env.SMTP_USER?.trim() || env.IMAP_EMAIL?.trim();
  const pass = env.SMTP_PASSWORD || env.IMAP_PASSWORD;
  if (!to || !host || !user || !pass) return null;
  return { to, from: env.NOTIFY_EMAIL_FROM?.trim() || user, host, port: Number(env.SMTP_PORT || 465), user, pass };
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function emailMessage(n: LeadNotification) {
  const subject = truncate(`New lead (${n.score}): ${n.summary || "New lead"}`, 140);
  const html = `<div style="font-family:-apple-system,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.45;color:#1c1917;max-width:600px">
  <p style="margin:0 0 4px"><strong>Lead score ${n.score}</strong> · from ${escapeHtml(n.source)}</p>
  <p style="margin:0 0 ${n.location || n.when ? 4 : 16}px">${escapeHtml(n.summary)}</p>
  ${n.location || n.when ? `<p style="margin:0 0 16px;color:#44403c">${[n.location && `📍 ${escapeHtml(n.location)}`, n.when && `📅 ${escapeHtml(n.when)}`].filter(Boolean).join(" &nbsp;·&nbsp; ")}</p>` : ""}
  <p style="margin:0 0 4px;color:#57534e;font-size:13px">Post</p>
  <blockquote style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #d6d3d1;color:#44403c">${escapeHtml(n.postExcerpt).replace(/\n/g, "<br>")}</blockquote>
  ${n.suggestedResponse ? `<p style="margin:0 0 4px;color:#57534e;font-size:13px">Suggested response</p>
  <p style="margin:0 0 16px;padding:10px 12px;background:#fdf2f8;border-radius:6px">${escapeHtml(n.suggestedResponse)}</p>` : ""}
  ${n.postUrl ? `<p style="margin:0"><a href="${escapeHtml(n.postUrl)}">Open the post</a></p>` : ""}
</div>`;
  return { subject, text: formatNotification(n), html };
}

/** Sends lead alerts by email over SMTP (see emailConfig). */
export function emailNotifier(config: EmailConfig): Notifier {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465, // 465 = TLS from the start; 587 upgrades with STARTTLS
    auth: { user: config.user, pass: config.pass },
  });
  return {
    id: "email",
    async send(n) {
      const message = emailMessage(n);
      const info = await transport.sendMail({ from: `LeadScout <${config.from}>`, to: config.to, ...message });
      return info.messageId;
    },
  };
}

import { formatNotification, type LeadNotification, type Notifier } from "./types";

export const consoleNotifier: Notifier = {
  id: "console",
  async send(n) {
    console.log(`\n[LeadScout] ${formatNotification(n)}\n`);
  },
};

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** Builds a Discord webhook payload with the lead as an embed. */
export function discordPayload(n: LeadNotification) {
  const fields = [
    { name: "Post", value: truncate(n.postExcerpt, 1024) },
    // A code block makes the reply easy to copy exactly, including on mobile.
    n.suggestedResponse && { name: "Suggested response", value: `\`\`\`\n${truncate(n.suggestedResponse, 1000)}\n\`\`\`` },
    n.postUrl && { name: "Original post", value: truncate(n.postUrl, 1024) },
  ].filter(Boolean);

  return {
    username: "LeadScout",
    // Post text comes from strangers; never let "@everyone" or role mentions in it ping the server.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: truncate(`Lead score ${n.score}: ${n.summary || "New lead"}`, 256),
        url: n.postUrl ?? undefined,
        description: `From ${truncate(n.source, 200)} · [Open dashboard](${n.dashboardUrl})`,
        color: n.score >= 85 ? 0x059669 : n.score >= 70 ? 0x10b981 : 0xf59e0b,
        fields,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** Posts to a Discord channel via an incoming webhook (DISCORD_WEBHOOK_URL). */
export function discordNotifier(webhookUrl: string): Notifier {
  return {
    id: "discord",
    async send(n) {
      const body = JSON.stringify(discordPayload(n));
      const post = () => fetch(webhookUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body });

      let res = await post();
      if (res.status === 429) {
        // Rate limited: wait as long as Discord asks (capped) and try once more.
        const retryAfter = Number((await res.json().catch(() => ({}))).retry_after ?? 1);
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter, 10) * 1000));
        res = await post();
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`Discord webhook failed (${res.status}): ${truncate(detail, 300)}`);
      }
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

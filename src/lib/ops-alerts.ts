import "server-only";

/**
 * Problem alerts for whoever runs LeadScout (not lead alerts): posted by the Discord bot to
 * DISCORD_ALERTS_CHANNEL_ID. Each problem has a key; it's posted once when it starts (after
 * `after` consecutive failures), again every REMIND_MS while it lasts, and a ✅ when it clears.
 * The launcher (scripts/run.mjs) posts crashes, starts and stops the same way.
 */

const REMIND_MS = 6 * 60 * 60 * 1000;

interface ProblemState {
  failures: number;
  alertedAt: number | null;
  title: string;
}

// On globalThis: Next.js loads this module separately for the scheduler and each API route.
const globalForOps = globalThis as unknown as { leadScoutProblems?: Map<string, ProblemState> };
const problems = (globalForOps.leadScoutProblems ??= new Map());

export function opsAlertsEnabled(): boolean {
  return Boolean(process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_ALERTS_CHANNEL_ID);
}

/** Posts a message to the alerts channel. Never throws. */
export async function postOpsAlert(content: string): Promise<void> {
  if (!opsAlertsEnabled()) return;
  try {
    const res = await fetch(`https://discord.com/api/v10/channels/${process.env.DISCORD_ALERTS_CHANNEL_ID}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` },
      // Error text can contain anything; never let it ping people.
      body: JSON.stringify({ content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`[alerts] Discord refused the alert (${res.status}): ${(await res.text()).slice(0, 200)}`);
  } catch (err) {
    console.error("[alerts] couldn't post to the alerts channel:", err instanceof Error ? err.message : err);
  }
}

/**
 * Records a failure. Alerts once `after` failures in a row have happened (1 = right away), then
 * reminds every 6 hours while it keeps failing.
 */
export function reportProblem(key: string, title: string, detail: string, { after = 1 } = {}): void {
  const state = problems.get(key) ?? { failures: 0, alertedAt: null, title };
  state.failures++;
  state.title = title;
  problems.set(key, state);
  if (state.failures < after) return;
  const now = Date.now();
  if (state.alertedAt !== null && now - state.alertedAt < REMIND_MS) return;
  const again = state.alertedAt !== null ? " (still happening)" : "";
  state.alertedAt = now;
  const streak = state.failures > 1 ? ` · ${state.failures} times in a row` : "";
  void postOpsAlert(`⚠️ **${title}**${again}${streak}\n${detail.slice(0, 1500)}`);
}

/** Clears a problem; posts a ✅ if it had been alerted. */
export function reportRecovered(key: string, message?: string): void {
  const state = problems.get(key);
  if (!state) return;
  problems.delete(key);
  if (state.alertedAt !== null) void postOpsAlert(`✅ **Resolved:** ${message ?? state.title}`);
}

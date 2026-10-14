import "server-only";
import { db } from "@/lib/db/client";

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

// Kept in the database (ops_problems), so a restart between an alert and its fix doesn't lose the
// "resolved" message, and every module instance Next.js loads sees the same state.
function getProblem(key: string): ProblemState | null {
  const row = db().prepare("select title, failures, alerted_at from ops_problems where key = ?").get(key) as
    | { title: string; failures: number; alerted_at: string | null }
    | undefined;
  return row ? { title: row.title, failures: row.failures, alertedAt: row.alerted_at ? Date.parse(row.alerted_at) : null } : null;
}

function saveProblem(key: string, state: ProblemState) {
  db()
    .prepare("insert or replace into ops_problems (key, title, failures, alerted_at) values (?, ?, ?, ?)")
    .run(key, state.title, state.failures, state.alertedAt ? new Date(state.alertedAt).toISOString() : null);
}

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
  const state = getProblem(key) ?? { failures: 0, alertedAt: null, title };
  state.failures++;
  state.title = title;
  const now = Date.now();
  const due = state.failures >= after && (state.alertedAt === null || now - state.alertedAt >= REMIND_MS);
  const again = state.alertedAt !== null ? " (still happening)" : "";
  if (due) state.alertedAt = now;
  saveProblem(key, state);
  if (!due) return;
  const streak = state.failures > 1 ? ` · ${state.failures} times in a row` : "";
  void postOpsAlert(`⚠️ **${title}**${again}${streak}\n${detail.slice(0, 1500)}`);
}

/** Clears a problem; posts a ✅ if it had been alerted. */
export function reportRecovered(key: string, message?: string): void {
  const state = getProblem(key);
  if (!state) return;
  db().prepare("delete from ops_problems where key = ?").run(key);
  if (state.alertedAt !== null) void postOpsAlert(`✅ **Resolved:** ${message ?? state.title}`);
}

/** True if a problem is currently open (failing, alerted or not). */
export function problemIsOpen(key: string): boolean {
  return getProblem(key) !== null;
}

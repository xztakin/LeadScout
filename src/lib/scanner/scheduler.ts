import "server-only";
import { reportProblem, reportRecovered } from "@/lib/ops-alerts";
import { startEmailWatcher, stopEmailWatcher } from "@/lib/sources/facebook-email-watch";
import { runScan, runSourceNow } from "./scan";

/**
 * Repeating scans inside the Next.js server process. Off until started: either with the `--scan`
 * flag (`npm start -- --scan`, which sets LEADSCOUT_AUTO_SCAN=true) or the dashboard's Start button.
 * The interval is SCAN_INTERVAL_MINUTES (default 15). On serverless hosts, call /api/scan from a
 * cron job instead.
 */

const DEFAULT_MINUTES = 15;

interface SchedulerState {
  timer: NodeJS.Timeout | null;
  startedAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  scanning: boolean;
}

export interface SchedulerStatus {
  running: boolean;
  scanning: boolean;
  intervalMinutes: number;
  startedAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

// Kept on globalThis so dev-mode reloads don't lose (or duplicate) the timer.
const globalForScheduler = globalThis as unknown as { leadScoutScheduler?: SchedulerState };
const state = (globalForScheduler.leadScoutScheduler ??= {
  timer: null,
  startedAt: null,
  nextRunAt: null,
  lastRunAt: null,
  scanning: false,
});

export function scanIntervalMinutes(): number {
  const minutes = Number(process.env.SCAN_INTERVAL_MINUTES);
  return minutes > 0 ? minutes : DEFAULT_MINUTES;
}

async function tick() {
  if (!state.timer) return; // stopped while waiting
  state.scanning = true;
  state.lastRunAt = new Date().toISOString();
  try {
    await runScan("scheduled"); // logs its own progress and summary
    reportRecovered("scan", "Scans are running again");
  } catch (err) {
    console.error("[scan] run failed:", err);
    reportProblem("scan", "A scan crashed", err instanceof Error ? err.message : String(err));
  } finally {
    state.scanning = false;
  }
  schedule();
}

/** Waits a full interval after each scan finishes, so long scans never overlap. */
function schedule() {
  if (!state.timer) return;
  const ms = scanIntervalMinutes() * 60 * 1000;
  state.nextRunAt = new Date(Date.now() + ms).toISOString();
  state.timer = setTimeout(tick, ms);
}

export function schedulerStatus(): SchedulerStatus {
  return {
    running: state.timer !== null,
    scanning: state.scanning,
    intervalMinutes: scanIntervalMinutes(),
    startedAt: state.startedAt,
    nextRunAt: state.timer ? state.nextRunAt : null,
    lastRunAt: state.lastRunAt,
  };
}

/** Starts repeating scans; the first one begins after `delayMs`. Does nothing if already running. */
export function startScheduler(delayMs = 0): SchedulerStatus {
  if (state.timer) return schedulerStatus();
  state.startedAt = new Date().toISOString();
  state.nextRunAt = new Date(Date.now() + delayMs).toISOString();
  state.timer = setTimeout(tick, delayMs);
  console.log(`[scan] scanning started: every ${scanIntervalMinutes()} minute(s)`);
  // Facebook notification emails are handled the moment they arrive, while the bot is on.
  startEmailWatcher(() => runSourceNow("facebook-email", "email"));
  return schedulerStatus();
}

/** Stops future scans. A scan already in progress finishes. */
export function stopScheduler(): SchedulerStatus {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
    stopEmailWatcher();
    state.startedAt = null;
    console.log(`[scan] scanning stopped${state.scanning ? " (the current scan will finish)" : ""}`);
  }
  return schedulerStatus();
}

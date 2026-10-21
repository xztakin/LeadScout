import "server-only";
import { reportProblem, reportRecovered } from "@/lib/ops-alerts";
import { startEmailWatcher, stopEmailWatcher } from "@/lib/sources/facebook-email-watch";
import { inQuietHours } from "./quiet-hours";
import { runScan, runSourceNow } from "./scan";

/**
 * Repeating scans inside the Next.js server process. Off until started: either with the `--scan`
 * flag (`npm start -- --scan`, which sets LEADSCOUT_AUTO_SCAN=true) or the dashboard's Start button.
 * Scans start on a fixed clock every SCAN_INTERVAL_MINUTES (default 15), e.g. :00, :10, :20 for 10,
 * however long the last scan took; a slot that comes while a scan is still running is skipped. Each
 * source's own minimum gap (e.g. FACEBOOK_SCAN_INTERVAL_MINUTES) decides whether it runs in a slot,
 * so those work best as multiples of this interval. No scheduled scans during quiet hours
 * (SCAN_QUIET_HOURS, see quiet-hours.ts); the first scan after them catches up. On serverless hosts,
 * call /api/scan from a cron job instead.
 */

const DEFAULT_MINUTES = 15;

interface SchedulerState {
  timer: NodeJS.Timeout | null;
  startedAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  scanning: boolean;
  /** Set while in quiet hours, so the skip is logged once rather than every slot. */
  quiet?: boolean;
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
  // Book the next slot first, so a long scan doesn't push the clock back.
  schedule();
  if (inQuietHours()) {
    if (!state.quiet) console.log(`[scan] quiet hours (${process.env.SCAN_QUIET_HOURS}); no scans until they end`);
    state.quiet = true;
    return;
  }
  if (state.quiet) console.log("[scan] quiet hours over; scanning again");
  state.quiet = false;
  if (state.scanning) {
    console.log("[scan] previous scan still running; skipping this slot");
    return;
  }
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
}

/** Sets the timer for the next slot on the clock: the next whole multiple of the interval. */
function schedule() {
  if (!state.timer) return;
  const ms = scanIntervalMinutes() * 60 * 1000;
  // Timers can fire a few ms early (e.g. 8:09:59.995 for the 8:10 slot): count from a second later,
  // so the slot that's just starting isn't booked a second time.
  const next = (Math.floor((Date.now() + 1000) / ms) + 1) * ms;
  state.nextRunAt = new Date(next).toISOString();
  state.timer = setTimeout(tick, next - Date.now());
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
  // During quiet hours new emails wait for the first scan after (it reads the folder too).
  startEmailWatcher(async () => (inQuietHours() ? null : runSourceNow("facebook-email", "email")));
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

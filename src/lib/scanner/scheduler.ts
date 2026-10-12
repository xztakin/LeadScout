import "server-only";
import { runScan } from "./scan";

const globalForScheduler = globalThis as unknown as { leadScoutScheduler?: NodeJS.Timeout };

/**
 * Runs a scan every SCAN_INTERVAL_MINUTES inside the Next.js server process.
 * Use this when LeadScout runs on an always-on machine (`npm start`). On serverless
 * hosts, call /api/scan from a cron job instead.
 */
export function startScheduler() {
  const minutes = Number(process.env.SCAN_INTERVAL_MINUTES);
  if (!minutes || minutes <= 0 || globalForScheduler.leadScoutScheduler) return;

  const tick = async () => {
    try {
      await runScan(); // logs its own progress and summary
    } catch (err) {
      console.error("[scan] run failed:", err);
    }
  };

  globalForScheduler.leadScoutScheduler = setInterval(tick, minutes * 60 * 1000);
  console.log(`[scan] scanning every ${minutes} minute(s)`);
  setTimeout(tick, 10_000); // first run shortly after startup
}

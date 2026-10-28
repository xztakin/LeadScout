import { createHash } from "node:crypto";

/**
 * Timing jitter for browser sources, so Facebook isn't visited on an exact clock (every 30 minutes
 * on the dot, always at :00/:30). Two parts:
 *   - the gap between runs varies by ±FACEBOOK_SCAN_JITTER (default 0.3, i.e. ±30%), and
 *   - a scheduled scan waits a random 0–FACEBOOK_SCAN_START_JITTER_MINUTES (default 4) before the
 *     first jittered source starts, so runs don't begin on the scheduler's :00/:10/:20 slots.
 */

const DEFAULT_GAP_JITTER = 0.3;
const DEFAULT_START_JITTER_MINUTES = 4;

export function gapJitter(): number {
  const value = Number(process.env.FACEBOOK_SCAN_JITTER ?? DEFAULT_GAP_JITTER);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.5) : DEFAULT_GAP_JITTER;
}

export function startJitterMinutes(): number {
  const value = Number(process.env.FACEBOOK_SCAN_START_JITTER_MINUTES ?? DEFAULT_START_JITTER_MINUTES);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 9) : DEFAULT_START_JITTER_MINUTES;
}

/**
 * The minimum gap after a run, varied by ±jitter. Derived from the source and its last run time,
 * so every scheduler tick until the next run sees the same gap (a fresh random draw per tick
 * would just make the source run as early as the jitter allows).
 */
export function jitteredGapMinutes(sourceId: string, baseMinutes: number, lastRunAt: string, jitter = gapJitter()): number {
  const hash = createHash("sha256").update(`${sourceId}|${lastRunAt}`).digest();
  const unit = hash.readUInt32BE(0) / 0x1_0000_0000; // [0, 1)
  return baseMinutes * (1 + jitter * (2 * unit - 1));
}

/** A random start delay in ms, 0 up to startJitterMinutes(). */
export function startDelayMs(maxMinutes = startJitterMinutes()): number {
  return Math.floor(Math.random() * maxMinutes * 60 * 1000);
}

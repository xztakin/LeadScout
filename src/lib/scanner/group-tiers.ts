import "server-only";
import { channelStats, type ChannelStats } from "@/lib/db/channel-stats";

/**
 * Ranks channels (Facebook groups) by how many leads they've produced, and decides which are due
 * for a scan:
 *
 *   hot   2+ leads in 30 days, or a strong (70+) lead in 30 days  → every run
 *   warm  any lead in 90 days, or still in its trial               → every FACEBOOK_WARM_EVERY_HOURS (3)
 *   cold  no leads in 90 days after the trial                      → every FACEBOOK_COLD_EVERY_HOURS (12)
 *
 * The trial lasts FACEBOOK_TRIAL_DAYS (7) from a group's first scan, and at least TRIAL_SCANS
 * scans. It's by time, not just scan count: a few scans in one evening (or while the Mac mostly
 * slept) aren't a fair test of a group.
 *
 * Due channels are returned best-first, so the most productive groups are scanned before anything
 * can interrupt a run (e.g. a Facebook security check).
 */

export type Tier = "hot" | "warm" | "cold";

/** The Facebook source's base interval (FACEBOOK_SCAN_INTERVAL_MINUTES, min 15, default 60) = the hot tier's. */
export function facebookBaseMinutes(): number {
  return Math.max(15, Number(process.env.FACEBOOK_SCAN_INTERVAL_MINUTES || 60));
}

export interface RankedChannel extends ChannelStats {
  url: string;
  tier: Tier;
  /** Why it's in this tier, for logs and the Analytics page. */
  reason: string;
  intervalMinutes: number;
  due: boolean;
  nextDueAt: string | null;
}

const TRIAL_SCANS = 3;
const trialDays = () => {
  const days = Number(process.env.FACEBOOK_TRIAL_DAYS);
  return Number.isFinite(days) && days >= 0 ? days : 7;
};
const TIER_ORDER: Record<Tier, number> = { hot: 0, warm: 1, cold: 2 };

const hours = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export function tierIntervals(baseMinutes: number): Record<Tier, number> {
  return {
    hot: baseMinutes,
    warm: Math.max(baseMinutes, hours("FACEBOOK_WARM_EVERY_HOURS", 3) * 60),
    cold: Math.max(baseMinutes, hours("FACEBOOK_COLD_EVERY_HOURS", 12) * 60),
  };
}

export function classify(stats: ChannelStats, now = Date.now()): { tier: Tier; reason: string } {
  if (stats.pinnedTier) return { tier: stats.pinnedTier, reason: `pinned ${stats.pinnedTier} (manual)` };
  if (stats.leads30 >= 2) return { tier: "hot", reason: `${stats.leads30} leads in 30 days` };
  if (stats.strongLeads30 >= 1) return { tier: "hot", reason: "strong lead (70+) in 30 days" };
  if (stats.leads90 >= 1) return { tier: "warm", reason: `${stats.leads90} lead(s) in 90 days` };
  if (stats.scans < TRIAL_SCANS) return { tier: "warm", reason: `new group (${stats.scans}/${TRIAL_SCANS} trial scans)` };
  const trialEnds = stats.firstScannedAt ? Date.parse(stats.firstScannedAt) + trialDays() * 24 * 60 * 60 * 1000 : 0;
  if (now < trialEnds) {
    const until = new Date(trialEnds).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return { tier: "warm", reason: `new group (trial until ${until})` };
  }
  return { tier: "cold", reason: `no leads in 90 days (${stats.scans} scans)` };
}

/**
 * All channels ranked best-first, with whether each is due. `keyOf` maps a configured URL to its
 * channel key. A small grace (5 min) keeps a group from just missing its slot on an hourly run.
 */
export function rankChannels(
  source: string,
  urls: string[],
  keyOf: (url: string) => string,
  baseMinutes: number,
  now = Date.now(),
): RankedChannel[] {
  const keys = urls.map(keyOf);
  const stats = channelStats(source, keys);
  const intervals = tierIntervals(baseMinutes);
  const GRACE_MS = 5 * 60 * 1000;

  return urls
    .map((url, i) => {
      const s = stats.get(keys[i])!;
      const { tier, reason } = classify(s, now);
      const intervalMinutes = intervals[tier];
      const next = s.lastScannedAt ? Date.parse(s.lastScannedAt) + intervalMinutes * 60 * 1000 : null;
      return {
        ...s,
        url,
        tier,
        reason,
        intervalMinutes,
        due: next === null || now + GRACE_MS >= next,
        nextDueAt: next ? new Date(next).toISOString() : null,
      };
    })
    .sort(
      (a, b) =>
        TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
        b.leads30 - a.leads30 ||
        b.leads90 - a.leads90 ||
        (a.lastScannedAt ?? "").localeCompare(b.lastScannedAt ?? ""), // longest-waiting first
    );
}

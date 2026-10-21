/**
 * Quiet hours: a daily window with no scheduled scans (SCAN_QUIET_HOURS, e.g. "03:00-08:00"), in the
 * business's time zone (SCAN_TIMEZONE, default America/Denver, i.e. Utah time with daylight saving).
 * Unset means no quiet hours. A window can cross midnight ("22:00-06:00").
 */

const DEFAULT_TIMEZONE = "America/Denver";

function parseClock(text: string): number | null {
  const match = text.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[1]) <= 24 && Number(match[2]) < 60 ? minutes : null;
}

/** The window as minutes after midnight, or null when unset or malformed. */
export function quietWindow(spec = process.env.SCAN_QUIET_HOURS): { start: number; end: number } | null {
  const [from, to] = (spec ?? "").split("-");
  if (!from || !to) return null;
  const start = parseClock(from);
  const end = parseClock(to);
  return start === null || end === null || start === end ? null : { start, end };
}

/** Minutes after midnight at `now`, in `timeZone`. */
function minutesInZone(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

export function inQuietHours(
  now = new Date(),
  spec = process.env.SCAN_QUIET_HOURS,
  timeZone = process.env.SCAN_TIMEZONE || DEFAULT_TIMEZONE,
): boolean {
  const window = quietWindow(spec);
  if (!window) return false;
  const minute = minutesInZone(now, timeZone);
  return window.start < window.end
    ? minute >= window.start && minute < window.end
    : minute >= window.start || minute < window.end; // crosses midnight
}

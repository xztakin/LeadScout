/**
 * Parses the post times Facebook shows ("Just now", "5m", "3 hrs", "about an hour ago", "2d", "1w", "Yesterday at 4:12 PM",
 * "Monday at 9:00 AM", "October 3", "Oct 3, 2025 at 4:00 PM", or an aria-label like
 * "Tuesday, October 7, 2026 at 3:12 PM"). Returns null for anything else.
 */

const MINUTE = 60 * 1000;
const UNIT_MS: Record<string, number> = {
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: MINUTE, min: MINUTE, mins: MINUTE, minute: MINUTE, minutes: MINUTE,
  h: 60 * MINUTE, hr: 60 * MINUTE, hrs: 60 * MINUTE, hour: 60 * MINUTE, hours: 60 * MINUTE,
  d: 24 * 60 * MINUTE, day: 24 * 60 * MINUTE, days: 24 * 60 * MINUTE,
  w: 7 * 24 * 60 * MINUTE, wk: 7 * 24 * 60 * MINUTE, wks: 7 * 24 * 60 * MINUTE, week: 7 * 24 * 60 * MINUTE, weeks: 7 * 24 * 60 * MINUTE,
  y: 365 * 24 * 60 * MINUTE, yr: 365 * 24 * 60 * MINUTE, yrs: 365 * 24 * 60 * MINUTE, year: 365 * 24 * 60 * MINUTE, years: 365 * 24 * 60 * MINUTE,
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function applyClock(date: Date, clock: string | undefined): Date {
  const match = clock?.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!match) return date;
  let hours = Number(match[1]) % 12;
  if (match[3]?.toLowerCase() === "pm") hours += 12;
  if (!match[3] && Number(match[1]) >= 12) hours = Number(match[1]); // 24-hour clock
  date.setHours(hours, Number(match[2]), 0, 0);
  return date;
}

export function parseFacebookTime(raw: string, now = new Date()): Date | null {
  const text = raw.replace(/\s+/g, " ").replace(/·.*$/, "").trim().toLowerCase();
  if (!text || text.length > 60) return null;

  if (text === "just now" || text === "now") return new Date(now);

  // "about an hour ago", "a day ago", "about 3 weeks ago" → "1 hour ago", "1 day ago", "3 weeks ago"
  const spelled = text.replace(/^(about|around|almost|over) /, "").replace(/^an? (?=[a-z]+( ago)?$)/, "1 ");
  const relative = spelled.match(/^(\d+)\s*([a-z]+)( ago)?$/);
  if (relative && UNIT_MS[relative[2]]) return new Date(now.getTime() - Number(relative[1]) * UNIT_MS[relative[2]]);

  const [day, clock] = text.split(/ at /);

  if (day === "today") return applyClock(new Date(now), clock);
  if (day === "yesterday") {
    const date = new Date(now);
    date.setDate(date.getDate() - 1);
    return applyClock(date, clock);
  }

  const weekday = WEEKDAYS.indexOf(day);
  if (weekday !== -1) {
    // "Monday at 9:00 AM" = the most recent Monday before today.
    const date = new Date(now);
    const back = (date.getDay() - weekday + 7) % 7 || 7;
    date.setDate(date.getDate() - back);
    return applyClock(date, clock);
  }

  // "October 3", "Oct 3, 2025", "Tuesday, October 7, 2026" (weekday prefix dropped)
  const dated = day.replace(/^[a-z]+day,\s*/, "").match(/^([a-z]+)\.? (\d{1,2})(?:,? (\d{4}))?$/);
  if (dated) {
    const month = MONTHS.indexOf(dated[1].slice(0, 3));
    if (month === -1) return null;
    const year = dated[3] ? Number(dated[3]) : now.getFullYear();
    let date = applyClock(new Date(year, month, Number(dated[2]), 12), clock);
    // No year and in the future means last year (e.g. "December 30" seen in January).
    if (!dated[3] && date.getTime() > now.getTime() + 24 * 60 * MINUTE) {
      date = applyClock(new Date(year - 1, month, Number(dated[2]), 12), clock);
    }
    return date;
  }

  return null;
}

/** The first candidate string that parses as a post time. */
export function firstPostTime(candidates: string[], now = new Date()): Date | null {
  for (const candidate of candidates) {
    const parsed = parseFacebookTime(candidate, now);
    if (parsed) return parsed;
  }
  return null;
}

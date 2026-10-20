/**
 * Finds explicit dates written in a post ("10/10/26", "10/10/2026", "October 10", "Oct 10, 2026",
 * "May 20th, 2027"), so a request for an event that has already happened can be excluded without
 * relying on the model. `reference` is when the post was written; dates without a year are taken
 * as the next occurrence on or after it (allowing a little slack for "last weekend"-style posts).
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const iso = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

function valid(year: number, month: number, day: number) {
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

function withYear(month: number, day: number, year: number | null, reference: Date): string | null {
  if (year !== null) {
    if (year < 100) year += 2000;
    return valid(year, month, day) ? iso(year, month, day) : null;
  }
  let y = reference.getFullYear();
  // "June 14" written in October means next June; allow two weeks of slack for recent dates.
  if (new Date(y, month - 1, day).getTime() < reference.getTime() - 14 * 24 * 60 * 60 * 1000) y += 1;
  return valid(y, month, day) ? iso(y, month, day) : null;
}

export function explicitDates(text: string, reference: Date): string[] {
  const dates: string[] = [];
  // 10/10/26, 10/10/2026, 10-10-26, and 10/10 (US month/day). In a range ("11/2-11/5") the "-11"
  // is the next date's month, not a year, so a year can't be followed by "/" or another digit.
  for (const m of text.matchAll(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4})(?![/\d]))?\b/g)) {
    const date = withYear(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null, reference);
    if (date) dates.push(date);
  }
  // October 10, Oct 10th, Oct. 10, 2026
  for (const m of text.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi)) {
    const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    const date = withYear(month, Number(m[2]), m[3] ? Number(m[3]) : null, reference);
    if (date) dates.push(date);
  }
  return dates;
}

/** Today's date (local) as YYYY-MM-DD. */
export function todayIso(now = new Date()): string {
  return iso(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/**
 * True if the event is clearly in the past: every explicit date in the post is before today, or
 * (with no explicit dates) the model's resolved date is before today but not before the post was
 * written (an earlier one is a mis-resolution, e.g. "in March" read as last March).
 */
export function eventHasPassed(text: string, modelIso: string | null, postedAt: string | null, now = new Date()): boolean {
  const today = todayIso(now);
  const reference = postedAt ? new Date(postedAt) : now;
  const found = explicitDates(text, Number.isNaN(reference.getTime()) ? now : reference);
  if (found.length > 0) return found.every((d) => d < today);
  // No explicit date: use the model's resolved date, but only if it's on/after the day the post
  // was written. A request can't be for an event before it was posted, so an earlier date means
  // the model resolved something like "in March" to last March; ignore it rather than drop a lead.
  if (modelIso === null || modelIso >= today || !postedAt || Number.isNaN(reference.getTime())) return false;
  return modelIso >= todayIso(reference);
}

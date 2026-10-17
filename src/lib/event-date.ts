/**
 * Event dates from the classifier. It's asked for YYYY-MM-DD, but for "May of 2027" it sometimes
 * returns a partial date with zeros ("2027-05-00", or "2027-00-00" for just a year), which isn't a
 * real date and printed as "Invalid Date". Used on the server and in the dashboard.
 */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The date if it's a real calendar day in YYYY-MM-DD form, otherwise null. */
export function exactDate(iso: string | null | undefined): string | null {
  const match = iso?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.getUTCDate() === Number(match[3]) ? iso! : null;
}

/** Wording for a partial date: "2027-05-00" → "May 2027", "2027-00-00" → "2027"; null otherwise. */
export function partialDateLabel(iso: string | null | undefined): string | null {
  const match = iso?.match(/^(\d{4})-(\d{2})-00$/);
  if (!match) return null;
  const month = Number(match[2]);
  if (month === 0) return match[1];
  return month <= 12 ? `${MONTHS[month - 1]} ${match[1]}` : null;
}

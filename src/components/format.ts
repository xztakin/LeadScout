import { exactDate, partialDateLabel } from "@/lib/event-date";

export function scoreColor(score: number): string {
  if (score >= 70) return "bg-emerald-600 text-white";
  if (score >= 40) return "bg-amber-400 text-amber-950";
  return "bg-stone-200 text-stone-600";
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatEventDate(iso: string): string {
  if (!exactDate(iso)) return partialDateLabel(iso) ?? iso;
  // Date-only strings parse as UTC midnight; format in UTC so the day doesn't shift.
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export const STATUS_STYLES: Record<string, string> = {
  new: "bg-sky-100 text-sky-800",
  responded: "bg-violet-100 text-violet-800",
  replied: "bg-amber-100 text-amber-800",
  booked: "bg-emerald-100 text-emerald-800",
  dismissed: "bg-stone-100 text-stone-500",
};

export const LOCATION_TIER_LABELS: Record<string, string> = {
  priority: "Priority area",
  service_area: "In service area",
  outside: "Outside area",
  unknown: "Location unknown",
};

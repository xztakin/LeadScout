import "server-only";
import { listLeadsForAnalytics, type AnalyticsLeadRow } from "@/lib/db/leads";

export interface FunnelStats {
  discovered: number;
  qualified: number;
  responded: number;
  replies: number;
  bookings: number;
  dismissed: number;
  /** bookings / responded */
  conversionRate: number | null;
  /** replies / responded */
  replyRate: number | null;
  averageScore: number | null;
  /** median minutes between discovery and response */
  medianResponseMinutes: number | null;
}

export interface GroupStats extends FunnelStats {
  key: string;
}

export interface Analytics {
  overall: FunnelStats;
  bySource: GroupStats[];
  byService: GroupStats[];
  last30Days: FunnelStats;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function funnel(rows: AnalyticsLeadRow[]): FunnelStats {
  const responded = rows.filter((r) => r.responded_at);
  const replies = rows.filter((r) => r.replied_at).length;
  const bookings = rows.filter((r) => r.status === "booked").length;
  const qualified = rows.filter((r) => r.is_legitimate);
  return {
    discovered: rows.length,
    qualified: qualified.length,
    responded: responded.length,
    replies,
    bookings,
    dismissed: rows.filter((r) => r.status === "dismissed").length,
    conversionRate: ratio(bookings, responded.length),
    replyRate: ratio(replies, responded.length),
    averageScore: qualified.length
      ? Math.round(qualified.reduce((sum, r) => sum + r.lead_score, 0) / qualified.length)
      : null,
    medianResponseMinutes: median(
      responded.map((r) => (Date.parse(r.responded_at!) - Date.parse(r.created_at)) / 60000),
    ),
  };
}

function groupBy(rows: AnalyticsLeadRow[], keyOf: (row: AnalyticsLeadRow) => string): GroupStats[] {
  const groups = new Map<string, AnalyticsLeadRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, ...funnel(group) }))
    .sort((a, b) => b.bookings - a.bookings || b.replies - a.replies || b.qualified - a.qualified);
}

export async function getAnalytics(): Promise<Analytics> {
  const rows = await listLeadsForAnalytics();
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  return {
    overall: funnel(rows),
    last30Days: funnel(rows.filter((r) => Date.parse(r.created_at) >= cutoff)),
    bySource: groupBy(rows, (r) => (r.source_channel ? `${r.source} · ${r.source_channel}` : r.source)),
    byService: groupBy(
      rows.filter((r) => r.is_legitimate),
      (r) => r.service_category ?? "Unknown",
    ),
  };
}

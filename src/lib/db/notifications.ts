import "server-only";
import { db } from "./client";

/** Alerts sent for leads (table lead_notifications; see migrations.ts). */
export interface LeadNotificationRecord {
  id: number;
  lead_id: string;
  channel: string;
  message_ref: string | null;
  sent_at: string;
  removed_at: string | null;
}

/** Records an alert. Re-recording the same message (channel + ref) updates its lead and clears removal. */
export function recordNotification(leadId: string, channel: string, messageRef: string | null, sentAt?: string) {
  db()
    .prepare(
      `insert into lead_notifications (lead_id, channel, message_ref, sent_at) values (?, ?, ?, coalesce(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
       on conflict (channel, message_ref) do update set lead_id = excluded.lead_id, removed_at = null`,
    )
    .run(leadId, channel, messageRef, sentAt ?? null);
}

export function markNotificationRemoved(channel: string, messageRef: string) {
  db()
    .prepare("update lead_notifications set removed_at = ? where channel = ? and message_ref = ?")
    .run(new Date().toISOString(), channel, messageRef);
}

/** Lead ids that currently have an alert in a channel (not removed). */
export function leadsWithNotification(channel: string): Set<string> {
  const rows = db()
    .prepare("select distinct lead_id from lead_notifications where channel = ? and removed_at is null")
    .all(channel) as { lead_id: string }[];
  return new Set(rows.map((r) => r.lead_id));
}

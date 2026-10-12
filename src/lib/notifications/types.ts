export interface LeadNotification {
  leadId: string;
  score: number;
  summary: string;
  postExcerpt: string;
  suggestedResponse: string | null;
  postUrl: string | null;
  dashboardUrl: string;
  source: string;
}

/** A place to send high-scoring lead alerts. Add Slack, SMS, push, etc. by implementing this. */
export interface Notifier {
  id: string;
  send(notification: LeadNotification): Promise<void>;
}

/** Shared plain-text rendering for providers that don't need custom formatting. */
export function formatNotification(n: LeadNotification): string {
  return [
    `New lead (score ${n.score}) from ${n.source}`,
    n.summary,
    "",
    `"${n.postExcerpt}"`,
    n.suggestedResponse ? `\nSuggested response:\n${n.suggestedResponse}` : null,
    n.postUrl ? `\nPost: ${n.postUrl}` : null,
    `Dashboard: ${n.dashboardUrl}`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

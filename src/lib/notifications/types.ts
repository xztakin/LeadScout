export interface LeadNotification {
  leadId: string;
  score: number;
  summary: string;
  postExcerpt: string;
  suggestedResponse: string | null;
  postUrl: string | null;
  /** Where the job is, as the post says it (e.g. "Toquerville"), when it says. */
  location: string | null;
  /** When it is, as the post says it (e.g. "Oct 24, 12:30–2:30pm"), when it says. */
  when: string | null;
  source: string;
}

/** A place to send high-scoring lead alerts. Add Slack, SMS, push, etc. by implementing this. */
export interface Notifier {
  id: string;
  /** Sends the alert; returns the provider's reference to it (e.g. a message id) when there is one. */
  send(notification: LeadNotification): Promise<string | void>;
}

/** Shared plain-text rendering for providers that don't need custom formatting. */
export function formatNotification(n: LeadNotification): string {
  return [
    `New lead (score ${n.score}) from ${n.source}`,
    n.summary,
    n.location ? `Where: ${n.location}` : null,
    n.when ? `When: ${n.when}` : null,
    "",
    `"${n.postExcerpt}"`,
    n.suggestedResponse ? `\nSuggested response:\n${n.suggestedResponse}` : null,
    n.postUrl ? `\nPost: ${n.postUrl}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

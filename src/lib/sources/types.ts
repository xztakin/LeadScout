import type { BusinessSettings, PostKind } from "@/lib/types";

/**
 * A post collected from any source, before analysis. Every LeadSource produces RawPosts;
 * everything downstream (dedup, scoring, responses, storage, notifications) only ever
 * sees this shape.
 */
export interface RawPost {
  /** Platform the post lives on, e.g. "facebook", "reddit", "web". */
  source: string;
  /** Stable identifier within the source, used for duplicate detection (post id or normalized URL). */
  externalId: string;
  url: string | null;
  text: string;
  authorName?: string | null;
  /** Where on the platform it was found, e.g. a Facebook group, subreddit, or company name. */
  channel?: string | null;
  /** Stable id of that channel (e.g. a Facebook group id), used to rank channels by lead history. */
  channelKey?: string | null;
  postedAt?: string | null;
  /** Defaults to "post". Job board results are "listing". */
  kind?: PostKind;
}

/** A source the user feeds by hand, e.g. pasting a Facebook post. */
export interface ManualLeadSource<Input = unknown> {
  /** Unique id, stored on each lead as `ingestion_method`. */
  id: string;
  label: string;
  kind: "manual";
  collect(input: Input): Promise<RawPost[]>;
}

export interface ScanContext {
  settings: BusinessSettings;
  /** Whatever this source returned as `cursor` last time it ran successfully (or null). */
  cursor: unknown;
  /**
   * Hands posts to the scanner as soon as they're read, so leads are analyzed and alerted on
   * while the source keeps going (instead of after it finishes). Returns immediately; the scanner
   * queues them. Posts passed here must not also be returned in ScanResult.posts.
   */
  emit?: (posts: RawPost[]) => void;
}

export interface ScanResult {
  posts: RawPost[];
  /** Saved and passed back next run, e.g. the newest item id seen. */
  cursor?: unknown;
  /** Non-fatal problems (e.g. one feed out of several failed). */
  warnings?: string[];
}

/** A source the scanner polls on a schedule. */
export interface AutomatedLeadSource {
  id: string;
  label: string;
  kind: "automated";
  /** Returns null if ready to run, otherwise what's missing (shown on the dashboard). */
  missingConfig(settings: BusinessSettings): string | null;
  /** Minimum minutes between runs, enforced by the scanner even for "Scan now". */
  minIntervalMinutes?: number;
  /**
   * Vary when it runs (FACEBOOK_SCAN_JITTER, FACEBOOK_SCAN_START_JITTER_MINUTES) so a browser
   * session doesn't visit on an exact clock, e.g. every 30 minutes on the dot.
   */
  jitter?: boolean;
  /** True if the source already searches for relevant posts, so the keyword filter is skipped. */
  prefiltered?: boolean;
  scan(context: ScanContext): Promise<ScanResult>;
}

export type LeadSource = ManualLeadSource<never> | AutomatedLeadSource;

export class SourceInputError extends Error {}

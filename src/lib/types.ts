export const LEAD_STATUSES = ["new", "responded", "replied", "booked", "dismissed"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LOCATION_TIERS = ["priority", "service_area", "outside", "unknown"] as const;
export type LocationTier = (typeof LOCATION_TIERS)[number];

/** Service categories that always exist in addition to the business's configured services. */
export const GENERAL_SERVICE = "General / unspecified";
export const OTHER_SERVICE = "Other";

/** "post": a social post to reply to. "listing": a job/gig listing to send an inquiry for. */
export type PostKind = "post" | "listing";

export interface BusinessSettings {
  business_name: string;
  website: string | null;
  business_type: string | null;
  home_location: string | null;
  service_radius_miles: number;
  /** Requests beyond the service radius but within this many miles still count (scored lower). 0 = off. */
  travel_radius_miles: number;
  priority_locations: string[];
  services_offered: string[];
  business_description: string | null;
  response_style: string | null;
  min_lead_score: number;
  notify_threshold: number;
  /** Business-specific rules for what counts as a lead (e.g. which job posts qualify). */
  lead_rules: string | null;
  /** Automated sources only analyze posts containing one of these (saves AI calls). */
  scan_keywords: string[];
  rss_feeds: string[];
  reddit_subreddits: string[];
  job_search_terms: string[];
  job_search_location: string | null;
  /** Group URLs for the opt-in Facebook browser source. */
  facebook_groups: string[];
  updated_at?: string;
}

export interface Lead {
  id: string;
  source: string;
  source_channel: string | null;
  ingestion_method: string;
  external_id: string;
  url: string | null;
  post_text: string;
  author_name: string | null;
  posted_at: string | null;
  content_hash: string;
  post_kind: PostKind;

  is_legitimate: boolean;
  lead_score: number;
  score_reason: string | null;
  summary: string | null;
  service_category: string | null;
  service_detail: string | null;
  location: string | null;
  location_tier: LocationTier | null;
  event_type: string | null;
  event_date: string | null;
  event_date_iso: string | null;
  analysis: unknown;
  model: string | null;

  ai_response: string | null;
  response_history: string[];

  status: LeadStatus;
  result: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  responded_at: string | null;
  replied_at: string | null;
  booked_at: string | null;
  dismissed_at: string | null;
  notified_at: string | null;
  /** Manual review from the Audit page: was the AI's decision right? */
  review: "correct" | "wrong" | null;
  reviewed_at: string | null;
}

/** Output of the lead classifier. */
export interface LeadAnalysis {
  is_legitimate: boolean;
  summary: string;
  service_category: string;
  service_detail: string | null;
  location: string | null;
  location_tier: LocationTier;
  event_type: string | null;
  event_date: string | null;
  event_date_iso: string | null;
  lead_score: number;
  score_reason: string;
}

export interface SourceState {
  source_id: string;
  cursor: unknown;
  last_run_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  last_fetched: number;
  last_matched: number;
  last_created: number;
}

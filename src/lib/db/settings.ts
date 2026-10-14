import "server-only";
import { db } from "./client";
import { assertColumns, decodeRow, encodeRow } from "./rows";
import type { BusinessSettings } from "@/lib/types";

const LIST_COLUMNS = [
  "priority_locations",
  "services_offered",
  "scan_keywords",
  "rss_feeds",
  "reddit_subreddits",
  "job_search_terms",
  "facebook_groups",
];

const SETTINGS_COLUMNS = [
  "business_name", "website", "business_type", "home_location", "service_radius_miles", "travel_radius_miles",
  "business_description", "response_style", "min_lead_score", "notify_threshold", "lead_rules",
  "job_search_location", "updated_at", ...LIST_COLUMNS,
];

export async function getSettings(): Promise<BusinessSettings> {
  const row = db().prepare("select * from business_settings where id = 1").get();
  if (!row) throw new Error("No business settings found. Delete the database file to re-create it with defaults.");
  const settings = decodeRow<BusinessSettings & { id?: number }>(row, { json: LIST_COLUMNS });
  delete settings.id;
  return settings;
}

export async function saveSettings(settings: Omit<BusinessSettings, "updated_at">): Promise<BusinessSettings> {
  const row = encodeRow({ ...settings, updated_at: new Date().toISOString() });
  const columns = Object.keys(row);
  assertColumns(columns, SETTINGS_COLUMNS);
  db()
    .prepare(`update business_settings set ${columns.map((c) => `${c} = @${c}`).join(", ")} where id = 1`)
    .run(row);
  return getSettings();
}

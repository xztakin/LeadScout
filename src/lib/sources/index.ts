import { facebookManualSource } from "./facebook-manual";
import type { AutomatedLeadSource, ManualLeadSource } from "./types";

/**
 * Registered lead sources. To add one, implement ManualLeadSource or AutomatedLeadSource
 * in a new file and add it here. Prefer permitted APIs and feeds;
 * the one exception, facebook-groups, is opt-in and documented in the README.
 *
 * Automated sources are loaded lazily since they pull in server-only libraries (browser, XML).
 */
const manualSources: ManualLeadSource<never>[] = [facebookManualSource];

export async function automatedSources(): Promise<AutomatedLeadSource[]> {
  const [
    { rssSource },
    { redditSource },
    { facebookGroupsSource },
    { facebookNotificationsSource },
    { facebookEmailSource },
    { utahFilmSource },
  ] = await Promise.all([
    import("./rss"),
    import("./reddit"),
    import("./facebook-groups"),
    import("./facebook-notifications"),
    import("./facebook-email"),
    import("./utah-film"),
  ]);
  // Notifications first: they point at groups with new posts, which are read before the regular group scan.
  return [
    facebookEmailSource,
    facebookNotificationsSource,
    facebookGroupsSource,
    redditSource,
    rssSource,
    utahFilmSource,
  ];
}

export function getManualSource(
  id: string,
): ManualLeadSource<unknown> | undefined {
  return manualSources.find((source) => source.id === id) as
    ManualLeadSource<unknown> | undefined;
}

export type {
  AutomatedLeadSource,
  LeadSource,
  ManualLeadSource,
  RawPost,
  ScanResult,
} from "./types";
export { SourceInputError } from "./types";

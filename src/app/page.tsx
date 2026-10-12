import { serviceCategories } from "@/lib/ai/classify";
import { getSettings } from "@/lib/db/settings";
import { LeadsDashboard } from "@/components/LeadsDashboard";
import { SetupError } from "@/components/SetupError";
import type { BusinessSettings } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function LeadsPage() {
  let settings: BusinessSettings;
  try {
    settings = await getSettings();
  } catch (err) {
    return <SetupError message={err instanceof Error ? err.message : String(err)} />;
  }
  const interval = Number(process.env.SCAN_INTERVAL_MINUTES);
  return (
    <LeadsDashboard
      services={serviceCategories(settings)}
      defaultMinScore={settings.min_lead_score}
      scanIntervalMinutes={interval > 0 ? interval : null}
    />
  );
}

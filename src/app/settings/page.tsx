import { getSettings } from "@/lib/db/settings";
import { SettingsForm } from "@/components/SettingsForm";
import { SetupError } from "@/components/SetupError";
import { TestNotificationButton } from "@/components/TestNotificationButton";
import type { BusinessSettings } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  let settings: BusinessSettings;
  try {
    settings = await getSettings();
  } catch (err) {
    return <SetupError message={err instanceof Error ? err.message : String(err)} />;
  }
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Business settings</h1>
        <p className="text-sm text-stone-500">Used to score leads and write responses. Changes apply to new analyses.</p>
      </div>
      <SettingsForm initial={settings} />
      <TestNotificationButton />
    </div>
  );
}

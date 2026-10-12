import { getAnalytics, type Analytics, type FunnelStats, type GroupStats } from "@/lib/analytics";
import { SetupError } from "@/components/SetupError";
import { getSettings } from "@/lib/db/settings";
import { activeFacebookGroups } from "@/lib/db/facebook-group-skips";
import { facebookBaseMinutes, rankChannels, type RankedChannel } from "@/lib/scanner/group-tiers";
import { facebookGroupId } from "@/lib/sources/facebook-group-id";

export const dynamic = "force-dynamic";

function percent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function duration(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 60) return `${Math.round(minutes)}m`;
  if (minutes < 60 * 24) return `${(minutes / 60).toFixed(1)}h`;
  return `${(minutes / 60 / 24).toFixed(1)}d`;
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-stone-200 bg-white p-4">
      <div className="text-xs font-medium text-stone-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-stone-400">{hint}</div>}
    </div>
  );
}

function FunnelRow({ title, stats }: { title: string; stats: FunnelStats }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-stone-600">{title}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Leads discovered" value={stats.discovered} hint={`${stats.qualified} real leads`} />
        <Stat label="Responded to" value={stats.responded} hint={`median ${duration(stats.medianResponseMinutes)} to respond`} />
        <Stat label="Replies" value={stats.replies} hint={`${percent(stats.replyRate)} reply rate`} />
        <Stat label="Bookings" value={stats.bookings} />
        <Stat label="Conversion rate" value={percent(stats.conversionRate)} hint="bookings ÷ responded" />
        <Stat label="Avg lead score" value={stats.averageScore ?? "—"} hint="real leads only" />
      </div>
    </section>
  );
}

function GroupTable({ title, keyLabel, rows }: { title: string; keyLabel: string; rows: GroupStats[] }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-stone-600">{title}</h2>
      <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-left text-xs text-stone-500">
            <tr>
              <th className="px-3 py-2 font-medium">{keyLabel}</th>
              <th className="px-3 py-2 text-right font-medium">Leads</th>
              <th className="px-3 py-2 text-right font-medium">Real leads</th>
              <th className="px-3 py-2 text-right font-medium">Avg score</th>
              <th className="px-3 py-2 text-right font-medium">Responded</th>
              <th className="px-3 py-2 text-right font-medium">Replies</th>
              <th className="px-3 py-2 text-right font-medium">Bookings</th>
              <th className="px-3 py-2 text-right font-medium">Conversion</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-stone-100">
                <td className="px-3 py-2 capitalize">{row.key}</td>
                <td className="px-3 py-2 text-right">{row.discovered}</td>
                <td className="px-3 py-2 text-right">{row.qualified}</td>
                <td className="px-3 py-2 text-right">{row.averageScore ?? "—"}</td>
                <td className="px-3 py-2 text-right">{row.responded}</td>
                <td className="px-3 py-2 text-right">{row.replies}</td>
                <td className="px-3 py-2 text-right font-medium">{row.bookings}</td>
                <td className="px-3 py-2 text-right">{percent(row.conversionRate)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-stone-400">No data yet</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const TIER_STYLES: Record<string, string> = {
  hot: "bg-rose-100 text-rose-800",
  warm: "bg-amber-100 text-amber-800",
  cold: "bg-sky-100 text-sky-800",
};

function every(minutes: number) {
  return minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

function GroupTiers({ groups }: { groups: RankedChannel[] }) {
  if (groups.length === 0) return null;
  return (
    <section>
      <h2 className="mb-1 text-sm font-semibold text-stone-600">Facebook groups (scan priority)</h2>
      <p className="mb-2 text-xs text-stone-500">
        Groups that produce leads are scanned more often. Hot: every run · Warm and new groups: less often · Cold: least.
      </p>
      <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-left text-xs text-stone-500">
            <tr>
              <th className="px-3 py-2 font-medium">Group</th>
              <th className="px-3 py-2 font-medium">Tier</th>
              <th className="px-3 py-2 text-right font-medium">Leads 30d</th>
              <th className="px-3 py-2 text-right font-medium">Leads 90d</th>
              <th className="px-3 py-2 font-medium">Scanned</th>
              <th className="px-3 py-2 font-medium">Next scan</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {groups.map((g) => (
              <tr key={g.url} className="border-t border-stone-100">
                <td className="px-3 py-2">
                  <a href={g.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                    {g.name ?? g.url.replace("https://www.facebook.com/groups/", "")}
                  </a>
                  <div className="text-xs text-stone-400">{g.reason}</div>
                </td>
                <td className="px-3 py-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${TIER_STYLES[g.tier]}`}>{g.tier}</span>
                  <div className="text-xs text-stone-400">every {every(g.intervalMinutes)}</div>
                </td>
                <td className="px-3 py-2 text-right">{g.leads30}</td>
                <td className="px-3 py-2 text-right">{g.leads90}</td>
                <td className="px-3 py-2 text-xs text-stone-500">
                  {g.lastScannedAt ? new Date(g.lastScannedAt).toLocaleString() : "never"}
                  {g.scans ? ` (${g.scans}×)` : ""}
                </td>
                <td className="px-3 py-2 text-xs text-stone-500">
                  {g.due ? "next run" : new Date(g.nextDueAt!).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default async function AnalyticsPage() {
  let analytics: Analytics;
  let groups: RankedChannel[] = [];
  try {
    analytics = await getAnalytics();
    const settings = await getSettings();
    groups = rankChannels("facebook", activeFacebookGroups(settings.facebook_groups), facebookGroupId, facebookBaseMinutes());
  } catch (err) {
    return <SetupError message={err instanceof Error ? err.message : String(err)} />;
  }

  return (
    <div className="space-y-8">
      <h1 className="text-lg font-semibold">Analytics</h1>
      <FunnelRow title="All time" stats={analytics.overall} />
      <FunnelRow title="Last 30 days" stats={analytics.last30Days} />
      <GroupTable title="Lead sources (best first)" keyLabel="Source" rows={analytics.bySource} />
      <GroupTable title="Services" keyLabel="Service" rows={analytics.byService} />
      <GroupTiers groups={groups} />
    </div>
  );
}

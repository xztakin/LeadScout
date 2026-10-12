"use client";

import { useCallback, useEffect, useState } from "react";
import type { SourceStatus } from "@/lib/scanner/scan";
import { formatDate } from "./format";
import { secondaryButton } from "./ui";

export function ScanPanel({ intervalMinutes, onScanned }: { intervalMinutes: number | null; onScanned: () => void }) {
  const [sources, setSources] = useState<SourceStatus[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [resuming, setResuming] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/scan");
    const body = await res.json().catch(() => ({}));
    if (res.ok) setSources(body.sources);
    else setMessage(body.error ?? "Couldn't load source status");
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function resumeGroup(groupId: string) {
    setResuming(groupId);
    setMessage(null);
    try {
      const res = await fetch("/api/facebook-groups", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn't resume group");
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't resume group");
    } finally {
      setResuming(null);
    }
  }

  async function scan() {
    setScanning(true);
    setMessage(null);
    try {
      const res = await fetch("/api/scan", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Scan failed");
      const results = body.results as { created: number; notified: number; status: string }[];
      const created = results.reduce((sum, r) => sum + r.created, 0);
      const notified = results.reduce((sum, r) => sum + r.notified, 0);
      const ran = results.filter((r) => r.status !== "skipped").length;
      setMessage(
        ran === 0
          ? "No sources are set up yet."
          : `Found ${created} new lead${created === 1 ? "" : "s"}${notified ? `, ${notified} sent as notifications` : ""}.`,
      );
      onScanned();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setScanning(false);
      load();
    }
  }

  return (
    <section className="rounded-lg border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Automatic scanning</h2>
          <p className="text-xs text-stone-500">
            {intervalMinutes
              ? `Scans every ${intervalMinutes} minute${intervalMinutes === 1 ? "" : "s"} while the server runs.`
              : "Scheduled scans are off. Set SCAN_INTERVAL_MINUTES or call /api/scan from a cron job."}
          </p>
        </div>
        <button className={secondaryButton} onClick={scan} disabled={scanning}>
          {scanning ? "Scanning..." : "Scan now"}
        </button>
      </div>
      {message && <p className="mt-2 text-sm text-stone-700">{message}</p>}
      {sources && (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {sources.map((source) => {
            const tone = source.missingConfig
              ? "bg-stone-300"
              : source.lastError && source.lastSuccessAt !== source.lastRunAt
                ? "bg-red-500"
                : source.lastError
                  ? "bg-amber-400"
                  : source.lastRunAt
                    ? "bg-emerald-500"
                    : "bg-sky-400";
            return (
              <li key={source.id} className="rounded-md border border-stone-100 bg-stone-50 px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${tone}`} />
                  <span className="font-medium text-stone-800">{source.label}</span>
                  {source.lastRunAt && !source.missingConfig && (
                    <span className="ml-auto text-stone-400">{formatDate(source.lastRunAt)}</span>
                  )}
                </div>
                <p className="mt-1 text-stone-500">
                  {source.missingConfig
                    ? `Not set up: ${source.missingConfig}`
                    : source.lastRunAt
                      ? `Last run: ${source.lastFetched} fetched, ${source.lastMatched} matched keywords, ${source.lastCreated} new`
                      : "Ready, hasn't run yet"}
                </p>
                {source.lastError && !source.missingConfig && (
                  <p className="mt-1 break-words text-red-600">{source.lastError}</p>
                )}
                {source.skippedGroups.length > 0 && (
                  <div className="mt-2 border-t border-stone-200 pt-2">
                    <p className="font-medium text-amber-700">Pending approval — skipped ({source.skippedGroups.length})</p>
                    <ul className="mt-2 space-y-2">
                      {source.skippedGroups.map((group) => (
                        <li key={group.group_id}>
                          <a href={group.url} target="_blank" rel="noopener noreferrer" className="font-medium text-stone-800 underline">
                            {group.name}
                          </a>
                          <p className="text-stone-500">{group.reason}</p>
                          <button
                            className="mt-1 text-sky-700 underline disabled:opacity-50"
                            disabled={scanning || resuming !== null}
                            onClick={() => resumeGroup(group.group_id)}
                          >
                            {resuming === group.group_id ? "Resuming..." : "Resume scanning (after approval)"}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

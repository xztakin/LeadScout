"use client";

import { useCallback, useEffect, useState } from "react";
import type { ScanRun, SourceRun } from "@/lib/db/runs";
import { formatDate } from "./format";
import { secondaryButton } from "./ui";

const PAGE = 30;

function duration(from: string, to: string | null): string {
  const ms = (to ? Date.parse(to) : Date.now()) - Date.parse(from);
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const SOURCE_STYLES: Record<SourceRun["status"], { dot: string; text: string; label: string }> = {
  running: { dot: "bg-sky-500 animate-pulse", text: "text-sky-700", label: "Running" },
  ok: { dot: "bg-emerald-500", text: "text-emerald-700", label: "Done" },
  skipped: { dot: "bg-stone-300", text: "text-stone-500", label: "Skipped" },
  error: { dot: "bg-red-500", text: "text-red-700", label: "Failed" },
};

function SourceRow({ source }: { source: SourceRun }) {
  const style = SOURCE_STYLES[source.status];
  const ran = source.status === "ok" || source.status === "running" || source.fetched > 0;
  return (
    <li className="grid grid-cols-[1rem_1fr] gap-x-2 py-1.5 text-xs sm:grid-cols-[1rem_14rem_1fr]">
      <span className={`mt-1 h-2 w-2 rounded-full ${style.dot}`} />
      <div>
        <span className="font-medium text-stone-800">{source.label}</span>{" "}
        <span className={style.text}>
          {style.label}
          {source.status !== "skipped" && ` · ${duration(source.started_at, source.finished_at)}`}
        </span>
      </div>
      <div className="col-start-2 text-stone-600 sm:col-start-3">
        {ran && (
          <span className="tabular-nums">
            {source.fetched} read → {source.matched} passed filter → {source.analyzed} analyzed →{" "}
            <span className={source.leads ? "font-semibold text-emerald-700" : ""}>
              {source.leads} lead{source.leads === 1 ? "" : "s"}
            </span>
            {source.notified ? ` (${source.notified} notified)` : ""}
          </span>
        )}
        {source.message && (
          <p className={`break-words ${source.status === "error" ? "text-red-600" : "text-stone-500"}`}>{source.message}</p>
        )}
      </div>
    </li>
  );
}

function RunCard({ run }: { run: ScanRun }) {
  const failed = run.sources.filter((s) => s.status === "error").length;
  const badge =
    run.status === "running"
      ? "bg-sky-100 text-sky-800"
      : run.status === "interrupted"
        ? "bg-amber-100 text-amber-800"
        : failed
          ? "bg-red-100 text-red-800"
          : "bg-emerald-100 text-emerald-800";
  const label = run.status === "running" ? "Running" : run.status === "interrupted" ? "Interrupted" : failed ? `${failed} failed` : "Done";
  return (
    <article className="rounded-lg border border-stone-200 bg-white p-3 shadow-sm">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{formatDate(run.started_at)}</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge}`}>{label}</span>
        <span className="text-xs text-stone-500">
          {run.trigger === "scheduled" ? "Scheduled" : run.trigger === "email" ? "New Facebook email" : "Started by hand"} ·{" "}
          {run.status === "interrupted" ? "stopped early" : duration(run.started_at, run.finished_at)}
        </span>
        {run.leads > 0 && (
          <span className="ml-auto text-sm font-semibold text-emerald-700">
            {run.leads} lead{run.leads === 1 ? "" : "s"}
          </span>
        )}
      </header>
      <ul className="mt-2 divide-y divide-stone-100 border-t border-stone-100">
        {run.sources.map((source) => (
          <SourceRow key={source.source_id} source={source} />
        ))}
      </ul>
    </article>
  );
}

export function RunsTable() {
  const [runs, setRuns] = useState<ScanRun[]>([]);
  const [total, setTotal] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (all: boolean, count: number) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/runs?limit=${count}&all=${all}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn't load runs");
      setRuns(body.runs);
      setTotal(body.total);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load runs");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(showAll, PAGE);
  }, [showAll, load]);

  // Keep a scan in progress up to date.
  const anyRunning = runs.some((run) => run.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => load(showAll, Math.max(PAGE, runs.length)), 5_000);
    return () => clearInterval(timer);
  }, [anyRunning, showAll, runs.length, load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Runs</h1>
          <p className="text-sm text-stone-500">Every scan, and what each source did in it. Kept for 30 days.</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-stone-600">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          Include scans where every source was skipped
        </label>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="space-y-3">
        {runs.map((run) => (
          <RunCard key={run.id} run={run} />
        ))}
      </div>
      {!loading && runs.length === 0 && (
        <p className="rounded-lg border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">
          No scans yet. Start the scanning bot from the Leads page or the menu bar icon.
        </p>
      )}
      {runs.length < total && (
        <button className={secondaryButton} disabled={loading} onClick={() => load(showAll, runs.length + PAGE)}>
          {loading ? "Loading…" : `Show more (${total - runs.length} older)`}
        </button>
      )}
    </div>
  );
}

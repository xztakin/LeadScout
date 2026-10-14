import "server-only";
import { db } from "./client";

/** Scan history for the Runs tab (tables scan_runs and source_runs; see migrations.ts). */

export type RunTrigger = "scheduled" | "manual" | "email";
export type SourceRunStatus = "running" | "ok" | "skipped" | "error";

export interface SourceRun {
  run_id: number;
  source_id: string;
  label: string;
  status: SourceRunStatus;
  started_at: string;
  finished_at: string | null;
  fetched: number;
  matched: number;
  analyzed: number;
  leads: number;
  notified: number;
  message: string | null;
}

export interface ScanRun {
  id: number;
  trigger: RunTrigger;
  status: "running" | "done" | "interrupted";
  started_at: string;
  finished_at: string | null;
  leads: number;
  notified: number;
  sources: SourceRun[];
}

// When this app process started: runs still marked running from before then were cut off by a
// restart. (Runs started since may be in progress alongside, e.g. a new-email check during a scan.)
const bootedAt = ((globalThis as unknown as { leadScoutBootedAt?: string }).leadScoutBootedAt ??= new Date().toISOString());

/** Starts a scan's record, marking runs cut off by an earlier restart as interrupted. */
export function startScanRun(trigger: RunTrigger): number {
  db().prepare("update scan_runs set status = 'interrupted' where status = 'running' and started_at < ?").run(bootedAt);
  db()
    .prepare(
      `update source_runs set status = 'error', message = coalesce(message, 'Interrupted (the app stopped mid-scan)')
       where status = 'running' and started_at < ?`,
    )
    .run(bootedAt);
  return Number(db().prepare("insert into scan_runs (trigger) values (?)").run(trigger).lastInsertRowid);
}

export function startSourceRun(runId: number, sourceId: string, label: string) {
  db()
    .prepare("insert or replace into source_runs (run_id, source_id, label, started_at) values (?, ?, ?, ?)")
    .run(runId, sourceId, label, new Date().toISOString());
}

export function finishSourceRun(
  runId: number,
  sourceId: string,
  result: { status: Exclude<SourceRunStatus, "running">; fetched: number; matched: number; analyzed: number; leads: number; notified: number; message?: string },
) {
  db()
    .prepare(
      `update source_runs set status = @status, finished_at = @finished_at, fetched = @fetched, matched = @matched,
         analyzed = @analyzed, leads = @leads, notified = @notified, message = @message
       where run_id = @run_id and source_id = @source_id`,
    )
    .run({ ...result, message: result.message ?? null, finished_at: new Date().toISOString(), run_id: runId, source_id: sourceId });
}

export function finishScanRun(runId: number, totals: { leads: number; notified: number }) {
  db()
    .prepare("update scan_runs set status = 'done', finished_at = ?, leads = ?, notified = ? where id = ?")
    .run(new Date().toISOString(), totals.leads, totals.notified, runId);
}

/**
 * Most recent scans first, with their sources. `activeOnly` leaves out scans where every source
 * was skipped (not set up, or ran too recently), which are most scans of a quiet bot.
 */
export function listScanRuns({ limit = 30, offset = 0, activeOnly = true } = {}): { total: number; runs: ScanRun[] } {
  const where = activeOnly
    ? "where exists (select 1 from source_runs s where s.run_id = scan_runs.id and s.status != 'skipped')"
    : "";
  const total = (db().prepare(`select count(*) as n from scan_runs ${where}`).get() as { n: number }).n;
  const runs = db()
    .prepare(`select * from scan_runs ${where} order by id desc limit ? offset ?`)
    .all(Math.min(limit, 200), offset) as Omit<ScanRun, "sources">[];
  const sourceRows = db().prepare("select * from source_runs where run_id = ? order by started_at");
  return { total, runs: runs.map((run) => ({ ...run, sources: sourceRows.all(run.id) as SourceRun[] })) };
}

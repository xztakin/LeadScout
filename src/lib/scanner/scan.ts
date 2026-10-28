import "server-only";
import { filterNewPosts } from "@/lib/db/leads";
import { listSourceStates, saveSourceState } from "@/lib/db/source-state";
import { getSettings } from "@/lib/db/settings";
import { listFacebookGroupSkips } from "@/lib/db/facebook-group-skips";
import { ingestPosts } from "@/lib/pipeline/process";
import { automatedSources, type AutomatedLeadSource, type RawPost } from "@/lib/sources";
import { postKeys } from "@/lib/dedup";
import { preventIdleSleep } from "@/lib/sleep";
import { jitteredGapMinutes, startDelayMs } from "./jitter";
import { prefilterReason } from "./prefilter";
import { linkPostsToLeads, recordPosts, type PostOutcome } from "@/lib/db/posts";
import { finishScanRun, finishSourceRun, startScanRun, startSourceRun, type RunTrigger } from "@/lib/db/runs";
import { reportProblem, reportRecovered } from "@/lib/ops-alerts";
import { keywordMatcher } from "@/lib/sources/normalize";
import type { BusinessSettings, Lead, SourceState } from "@/lib/types";

/** Upper bound on AI analyses per source per run, to keep cost and run time predictable. */
const MAX_ANALYSES_PER_SOURCE = Number(process.env.SCAN_MAX_ANALYSES_PER_SOURCE || 25);
/** Posts older than this are ignored; they're unlikely to still need someone. */
const MAX_AGE_DAYS = Number(process.env.SCAN_MAX_AGE_DAYS || 14);
/** SCAN_DEBUG=true also logs every post that gets filtered out, and why. */
const DEBUG = process.env.SCAN_DEBUG === "true";

function log(sourceId: string, message: string) {
  console.log(`[scan] ${sourceId}: ${message}`);
}

const preview = (text: string) => JSON.stringify(text.replace(/\s+/g, " ").trim().slice(0, 90));
const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`;

export interface SourceScanSummary {
  sourceId: string;
  label: string;
  status: "ok" | "skipped" | "error";
  message?: string;
  fetched: number;
  matched: number;
  /** Posts sent to the AI. */
  analyzed: number;
  created: number;
  /** Of the posts created, how many the AI judged leads. */
  leads: number;
  notified: number;
}

// Kept on globalThis: Next.js loads this module separately for the startup scheduler
// (instrumentation) and for each API route, and a module-level variable would let a scan started
// from the dashboard run alongside the scheduler's, both opening the same Facebook profile.
const globalForScan = globalThis as unknown as {
  leadScoutScanRunning?: Promise<SourceScanSummary[]> | null;
  /** Sources being scanned right now, with when they started (for the dashboard). */
  leadScoutSourcesRunning?: Map<string, string>;
};
const sourcesRunning = (globalForScan.leadScoutSourcesRunning ??= new Map());

// One run of a source at a time (a new-email check and a scheduled scan could otherwise read the
// same emails twice). Kept on globalThis like the other scan state.
const sourceLocks = ((globalThis as unknown as { leadScoutSourceLocks?: Map<string, Promise<unknown>> }).leadScoutSourceLocks ??=
  new Map());
function withSourceLock<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
  const previous = sourceLocks.get(sourceId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  sourceLocks.set(sourceId, next);
  return next.finally(() => {
    if (sourceLocks.get(sourceId) === next) sourceLocks.delete(sourceId);
  });
}

/**
 * Runs one source right away (ignoring its minimum interval), e.g. when a Facebook notification
 * email arrives. Recorded on the Runs tab like any scan.
 */
export async function runSourceNow(sourceId: string, trigger: RunTrigger): Promise<SourceScanSummary | null> {
  const [settings, states, sources] = await Promise.all([getSettings(), listSourceStates(), automatedSources()]);
  const source = sources.find((s) => s.id === sourceId);
  if (!source) return null;
  return withSourceLock(sourceId, async () => {
    const state = (await listSourceStates()).find((s) => s.source_id === sourceId) ?? states.find((s) => s.source_id === sourceId);
    const runId = startScanRun(trigger);
    sourcesRunning.set(source.id, new Date().toISOString());
    startSourceRun(runId, source.id, source.label);
    try {
      const summary = await scanSource(source, settings, state, { ignoreInterval: true });
      finishSourceRun(runId, source.id, summary);
      finishScanRun(runId, { leads: summary.leads, notified: summary.notified });
      alertOnSourceResult(source, summary);
      return summary;
    } finally {
      sourcesRunning.delete(source.id);
    }
  });
}

/** After a failed run, try again this soon instead of waiting the source's full interval. */
const RETRY_AFTER_FAILURE_MINUTES = 10;

/**
 * Runs every configured automated source once: fetch → keyword filter → analyze/score/respond
 * → store → notify. Concurrent calls share the in-flight run.
 */
export function runScan(trigger: RunTrigger = "manual"): Promise<SourceScanSummary[]> {
  if (!globalForScan.leadScoutScanRunning) {
    // Keep the Mac from idle-sleeping partway through (the browser freezes and page loads time out).
    const allowSleep = preventIdleSleep();
    globalForScan.leadScoutScanRunning = scanAll(trigger).finally(() => {
      allowSleep();
      globalForScan.leadScoutScanRunning = null;
    });
  }
  return globalForScan.leadScoutScanRunning;
}

async function scanAll(trigger: RunTrigger): Promise<SourceScanSummary[]> {
  const started = Date.now();
  const [settings, states, sources] = await Promise.all([getSettings(), listSourceStates(), automatedSources()]);
  console.log(`[scan] starting scan of ${sources.length} source(s)`);
  const summaries: SourceScanSummary[] = [];
  const runId = startScanRun(trigger);
  // Scheduled scans wait a random few minutes before the first Facebook browser source starts.
  let startDelayed = trigger !== "scheduled";
  const beforeJitteredStart = async () => {
    if (startDelayed) return;
    startDelayed = true;
    const delay = startDelayMs();
    if (delay < 1000) return;
    console.log(`[scan] waiting ${Math.round(delay / 1000)}s before the Facebook browser scans (timing jitter)`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  };
  for (const source of sources) {
    const state = states.find((s) => s.source_id === source.id);
    sourcesRunning.set(source.id, new Date().toISOString());
    startSourceRun(runId, source.id, source.label);
    try {
      // Waits if the same source is already running (e.g. an instant new-email check).
      const summary = await withSourceLock(source.id, async () =>
        scanSource(source, settings, (await listSourceStates()).find((s) => s.source_id === source.id) ?? state, { beforeJitteredStart }),
      );
      summaries.push(summary);
      finishSourceRun(runId, source.id, summary);
      alertOnSourceResult(source, summary);
    } catch (err) {
      finishSourceRun(runId, source.id, {
        status: "error", fetched: 0, matched: 0, analyzed: 0, leads: 0, notified: 0,
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      sourcesRunning.delete(source.id);
    }
  }
  finishScanRun(runId, {
    leads: summaries.reduce((sum, s) => sum + s.leads, 0),
    notified: summaries.reduce((sum, s) => sum + s.notified, 0),
  });

  const ran = summaries.filter((s) => s.status === "ok");
  const failed = summaries.filter((s) => s.status === "error");
  const skipped = summaries.filter((s) => s.status === "skipped");
  const created = summaries.reduce((sum, s) => sum + s.created, 0);
  const notified = summaries.reduce((sum, s) => sum + s.notified, 0);
  console.log(
    `[scan] done in ${seconds(started)}: ${created} new lead(s), ${notified} notification(s) | ` +
      `ran: ${ran.map((s) => s.sourceId).join(", ") || "none"} | ` +
      `failed: ${failed.map((s) => s.sourceId).join(", ") || "none"} | ` +
      `skipped: ${skipped.map((s) => s.sourceId).join(", ") || "none"}`,
  );
  if (ran.length === 0 && failed.length === 0) {
    console.log("[scan] no source is set up yet; see the reasons above (or the scan panel on the Leads page)");
  }
  return summaries;
}

/**
 * Posts source problems to the alerts channel. Anything that needs a person (a Facebook login or
 * security check) alerts right away, whether the run failed outright, stopped partway with a
 * warning, or was skipped because scanning is paused for it; it's re-reported every run, so the
 * 6-hourly reminder keeps coming until it's fixed. Other failures alert after a repeat (Reddit
 * after 3, since it refuses requests from time to time).
 */
function alertOnSourceResult(source: AutomatedLeadSource, summary: SourceScanSummary) {
  const key = `source:${source.id}`;
  const message = summary.message ?? "";
  const needsPerson = /log ?in|checkpoint|verif|security check|two-factor|captcha/i.test(message);
  if (needsPerson) {
    reportProblem(key, `${source.label} needs you`, message, { after: 1 });
  } else if (summary.status === "error") {
    reportProblem(key, `${source.label} failed`, message || "unknown error", { after: source.id === "reddit" ? 3 : 2 });
  } else if (summary.status === "ok") {
    reportRecovered(key, `${source.label} is working again`);
  }
}

async function scanSource(
  source: AutomatedLeadSource,
  settings: BusinessSettings,
  state: SourceState | undefined,
  { ignoreInterval = false, beforeJitteredStart }: { ignoreInterval?: boolean; beforeJitteredStart?: () => Promise<void> } = {},
): Promise<SourceScanSummary> {
  const summary: SourceScanSummary = {
    sourceId: source.id,
    label: source.label,
    status: "ok",
    fetched: 0,
    matched: 0,
    analyzed: 0,
    created: 0,
    leads: 0,
    notified: 0,
  };

  const missing = source.missingConfig(settings);
  if (missing) {
    log(source.id, `skipped: ${missing}`);
    return { ...summary, status: "skipped", message: missing };
  }

  if (!ignoreInterval && source.minIntervalMinutes && state?.last_run_at) {
    // A failed run (e.g. the browser couldn't start) is retried sooner than a successful one is repeated.
    const failed = Boolean(state.last_error) && state.last_success_at !== state.last_run_at;
    const minutes = failed
      ? Math.min(source.minIntervalMinutes, RETRY_AFTER_FAILURE_MINUTES)
      : source.jitter ? jitteredGapMinutes(source.id, source.minIntervalMinutes, state.last_run_at) : source.minIntervalMinutes;
    // Scans start on a fixed clock, and last_run_at is stamped a little after the slot starts: a
    // little grace (up to 5 min) keeps a source due at :20 from slipping to the next slot.
    const graceMs = Math.min(5, minutes / 4) * 60 * 1000;
    const nextRun = Date.parse(state.last_run_at) + minutes * 60 * 1000 - graceMs;
    if (Date.now() < nextRun) {
      const time = new Date(nextRun).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      const every = source.jitter ? `about every ${source.minIntervalMinutes} min (varied)` : `at most every ${source.minIntervalMinutes} min`;
      const why = failed ? `last run failed; retrying after ${time}` : `ran recently; runs ${every}, next after ${time}`;
      log(source.id, `skipped: ${why}`);
      return { ...summary, status: "skipped", message: failed ? `Last run failed; retrying after ${time}.` : `Runs ${every}; next after ${time}.` };
    }
  }
  if (source.jitter) await beforeJitteredStart?.();

  const startedAt = new Date().toISOString();
  const started = Date.now();
  log(source.id, "running");
  // Posts are processed as a stream: a source can hand them over as it reads them (emit), and
  // each batch goes through the same steps in order while the source keeps fetching, so a lead
  // is analyzed and alerted on right away. Sources that don't emit just return all posts at the end.
  const matcher = source.prefiltered ? null : keywordMatcher(settings.scan_keywords);
  const totals = { fetched: 0, recent: 0, matched: 0, unseen: 0, analyzed: 0, queued: 0 };
  const created: Lead[] = [];
  const errors: string[] = [];
  let queue: Promise<void> = Promise.resolve();

  // `capped`: whether MAX_ANALYSES_PER_SOURCE applies. Streamed posts (Facebook groups) aren't
  // capped: the reader remembers every post it reads and stops at them next time, so a post held
  // back by the cap would never be analyzed. Its volume is already limited by the keyword filter
  // and by stopping at posts read in earlier scans.
  const processBatch = async (posts: RawPost[], capped: boolean) => {
    const cutoff = Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    const recent = posts.filter((post) => !post.postedAt || Date.parse(post.postedAt) >= cutoff);
    // Keyword, request wording, or a question about an occasion (see prefilter.ts); the AI decides.
    const reasons = new Map(recent.map((post) => [post, matcher ? prefilterReason(post.text, matcher) : "no keyword filter"]));
    const matched = recent.filter((post) => reasons.get(post) !== null);
    const unseen = await filterNewPosts(matched.map((post) => ({ ...post, keys: postKeys(post) })));
    // Oldest first, so if we hit the cap the newer posts are picked up next run.
    const room = capped ? Math.max(0, MAX_ANALYSES_PER_SOURCE - totals.analyzed) : unseen.length;
    const batch = unseen.sort((a, b) => (a.postedAt ?? "").localeCompare(b.postedAt ?? "")).slice(0, room);

    // Keep every post read, not just the ones sent to the AI (the posts table), with what happened to it.
    {
      const recentSet = new Set(recent);
      const unseenIds = new Set(unseen.map((p) => p.externalId));
      const batchIds = new Set(batch.map((p) => p.externalId));
      // KEEP_FILTERED_POSTS=false skips posts the keyword filter rejected (they're most of the volume).
      const keepFiltered = process.env.KEEP_FILTERED_POSTS !== "false";
      recordPosts(
        posts.flatMap((post) => {
          const filterReason = reasons.get(post) ?? null;
          const outcome: PostOutcome = !recentSet.has(post)
            ? "too_old"
            : filterReason === null
              ? "filtered"
              : !unseenIds.has(post.externalId)
                ? "already_analyzed"
                : batchIds.has(post.externalId)
                  ? "analyzed"
                  : "held";
          return outcome === "filtered" && !keepFiltered ? [] : [{ post, outcome, filterReason }];
        }),
      );
    }

    totals.fetched += posts.length;
    totals.recent += recent.length;
    totals.matched += matched.length;
    totals.unseen += unseen.length;
    totals.analyzed += batch.length;
    totals.queued += unseen.length - batch.length;

    if (DEBUG) {
      const recentSet = new Set(recent);
      const matchedSet = new Set(matched);
      const unseenKeys = new Set(unseen.map((p) => `${p.source}|${p.externalId}`));
      for (const post of posts) {
        const reason = !recentSet.has(post)
          ? `too old (${post.postedAt?.slice(0, 10)})`
          : !matchedSet.has(post)
            ? "no keyword, request wording, or question"
            : !unseenKeys.has(`${post.source}|${post.externalId}`)
              ? "seen before"
              : null;
        if (reason) log(source.id, `  skip [${reason}] ${preview(post.text)}`);
      }
    }

    const results = await ingestPosts(batch, source.id, settings);
    linkPostsToLeads(
      results.flatMap((r) => (r.status === "created" ? [{ source: r.lead.source, externalId: r.lead.external_id, leadId: r.lead.id }] : [])),
    );
    for (const r of results) {
      if (r.status === "created") {
        const lead = r.lead;
        created.push(lead);
        log(
          source.id,
          `  ${lead.is_legitimate ? "LEAD" : "not a lead"} [${lead.lead_score}] ${lead.service_category ?? "?"} · ` +
            `${lead.location ?? "no location"}${lead.notified_at ? " · notified" : ""} | ${preview(lead.summary || lead.post_text)}`,
        );
      } else if (r.status === "duplicate") {
        log(source.id, `  duplicate (saved meanwhile) ${preview(r.post.text)}`);
      } else {
        errors.push(r.error);
        log(source.id, `  ERROR analyzing ${preview(r.post.text)}: ${r.error}`);
      }
    }
  };

  const enqueue = (posts: RawPost[], capped: boolean) => {
    if (posts.length === 0) return;
    queue = queue.then(() => processBatch(posts, capped)).catch((err) => {
      errors.push(err instanceof Error ? err.message : String(err));
      log(source.id, `  ERROR processing posts: ${errors.at(-1)}`);
    });
  };

  const emit = (posts: RawPost[]) => enqueue(posts, false);

  try {
    let result: Awaited<ReturnType<AutomatedLeadSource["scan"]>>;
    try {
      result = await source.scan({ settings, cursor: state?.cursor ?? null, emit });
    } finally {
      // Finish analyzing whatever was already read, even if the source then failed.
      await queue;
    }
    enqueue(result.posts, true);
    await queue;

    log(source.id, `fetched ${totals.fetched} post(s) in ${seconds(started)}`);
    for (const warning of result.warnings ?? []) log(source.id, `warning: ${warning}`);
    log(
      source.id,
      `${totals.fetched} fetched → ${totals.recent} from the last ${MAX_AGE_DAYS} days → ` +
        `${totals.matched} ${matcher ? "pass the keyword/request filter" : "(no keyword filter)"} → ${totals.unseen} not seen before → ` +
        `analyzed ${totals.analyzed}${totals.queued ? ` (cap ${MAX_ANALYSES_PER_SOURCE}; ${totals.queued} wait for the next run)` : ""}`,
    );
    if (totals.fetched === 0) {
      log(source.id, "nothing fetched; see the source's lines above for what each feed/group/search returned");
    } else if (matcher && totals.recent > 0 && totals.matched === 0) {
      log(source.id, `no post mentions a keyword (${settings.scan_keywords.join(", ")}); set SCAN_DEBUG=true to see the posts`);
    }

    summary.fetched = totals.fetched;
    summary.matched = totals.matched;
    summary.created = created.length;
    summary.analyzed = totals.analyzed;
    summary.leads = created.filter((lead) => lead.is_legitimate).length;
    summary.notified = created.filter((lead) => lead.notified_at).length;
    const problems = [
      ...(result.warnings ?? []),
      ...errors,
      ...(totals.queued ? [`${totals.queued} more posts queued for the next run`] : []),
    ];
    if (problems.length) summary.message = [...new Set(problems)].slice(0, 5).join("; ");
    // Posts that couldn't be analyzed (e.g. the AI model is down) are missed leads: alert at once.
    if (errors.length) {
      reportProblem(`analysis:${source.id}`, `${errors.length} post(s) from ${source.label} couldn't be analyzed`, errors[0]);
    } else if (totals.analyzed > 0) {
      reportRecovered(`analysis:${source.id}`, `Posts from ${source.label} are being analyzed again`);
    }
    log(
      source.id,
      `finished in ${seconds(started)}: ${created.filter((lead) => lead.is_legitimate).length} lead(s), ` +
        `${created.filter((lead) => !lead.is_legitimate).length} not leads, ${summary.notified} notified, ${errors.length} error(s)`,
    );

    // Only advance the cursor once everything it covers was processed; dedup makes re-reading safe.
    const complete = totals.queued === 0 && errors.length === 0;
    await saveSourceState({
      source_id: source.id,
      ...(complete && result.cursor !== undefined ? { cursor: result.cursor } : {}),
      last_run_at: startedAt,
      last_success_at: startedAt,
      last_error: summary.message ?? null,
      last_fetched: summary.fetched,
      last_matched: summary.matched,
      last_created: summary.created,
    });
  } catch (err) {
    summary.status = "error";
    summary.message = err instanceof Error ? err.message : String(err);
    summary.fetched = totals.fetched;
    summary.matched = totals.matched;
    summary.created = created.length;
    summary.analyzed = totals.analyzed;
    summary.leads = created.filter((lead) => lead.is_legitimate).length;
    summary.notified = created.filter((lead) => lead.notified_at).length;
    if (created.length) log(source.id, `${created.length} post(s) were analyzed before the failure and are saved`);
    log(source.id, `FAILED after ${seconds(started)}: ${summary.message}`);
    if (DEBUG) console.error(err);
    await saveSourceState({ source_id: source.id, last_run_at: startedAt, last_error: summary.message }).catch(
      (saveErr) => console.error("[scan] failed to save state:", saveErr),
    );
  }
  return summary;
}

/** Status of every automated source, for the dashboard. */
export async function sourceStatuses() {
  const [settings, states, sources] = await Promise.all([getSettings(), listSourceStates(), automatedSources()]);
  return sources.map((source) => {
    const state = states.find((s) => s.source_id === source.id);
    return {
      id: source.id,
      label: source.label,
      missingConfig: source.missingConfig(settings),
      lastRunAt: state?.last_run_at ?? null,
      lastSuccessAt: state?.last_success_at ?? null,
      lastError: state?.last_error ?? null,
      lastFetched: state?.last_fetched ?? 0,
      lastMatched: state?.last_matched ?? 0,
      lastCreated: state?.last_created ?? 0,
      runningSince: sourcesRunning.get(source.id) ?? null,
      skippedGroups: source.id === "facebook-groups" ? listFacebookGroupSkips() : [],
    };
  });
}

export type SourceStatus = Awaited<ReturnType<typeof sourceStatuses>>[number];

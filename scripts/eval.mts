// Measures the classifier against the evaluation set (made with `npm run eval:snapshot`).
// Re-classifies every case with the current code and model, then reports accuracy, precision,
// recall, every mistake, and what changed since the previous run. Changes nothing in the database.
//
// Usage: npm run eval                          (every case; with a local model this takes a while)
//        npm run eval -- --sample 100          (every lead plus 100 random non-leads, same pick each time)
//        npm run eval -- --limit 20            (first 20 cases, for a quick smoke test)
//        npm run eval -- --current-settings    (use today's Settings instead of the ones saved with the set)
//        npm run eval -- --concurrency 2       (classify 2 posts at a time; only helps if the model server allows it)
//
// Each run is saved to data/eval/runs/<time>.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { classifyPost } from "@/lib/ai/classify";
import { getSettings } from "@/lib/db/settings";
import { prefilterReason } from "@/lib/scanner/prefilter";
import { keywordMatcher } from "@/lib/sources/normalize";
import { EVAL_RUNS_DIR, EVAL_SET_PATH, type EvalCase, type EvalResult, type EvalSet } from "./eval-types.mts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (!existsSync(EVAL_SET_PATH)) {
  console.error(`No evaluation set at ${EVAL_SET_PATH}. Make one with: npm run eval:snapshot`);
  process.exit(1);
}
const set: EvalSet = JSON.parse(readFileSync(EVAL_SET_PATH, "utf8"));
const settings = process.argv.includes("--current-settings") ? await getSettings() : set.settings;
const matcher = keywordMatcher(settings.scan_keywords);

// Pick the cases: optionally every lead plus a fixed random sample of non-leads.
let cases: EvalCase[] = set.cases;
const sample = Number(arg("sample"));
if (sample > 0) {
  let seed = 42;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const nots = cases.filter((c) => c.label === "not").map((c) => [random(), c] as const).sort((a, b) => a[0] - b[0]);
  cases = [...cases.filter((c) => c.label === "lead"), ...nots.slice(0, sample).map(([, c]) => c)];
}
const limit = Number(arg("limit"));
if (limit > 0) cases = cases.slice(0, limit);
const concurrency = Math.max(1, Math.min(8, Number(arg("concurrency")) || 1));

console.log(`evaluating ${cases.length} of ${set.cases.length} cases (${cases.filter((c) => c.label === "lead").length} leads)` +
  `${settings === set.settings ? " with the set's saved settings" : " with current settings"}\n`);

const started = Date.now();
const results: EvalResult[] = new Array(cases.length);
let next = 0, done = 0, failedInARow = 0, aborted: string | null = null;
async function worker() {
  while (next < cases.length && !aborted) {
    const i = next++;
    const c = cases[i];
    const passed_filter = prefilterReason(c.text, matcher) !== null;
    try {
      const a = await classifyPost(
        { source: c.source, externalId: c.id, url: c.url, text: c.text, authorName: c.author_name, channel: c.channel, postedAt: c.posted_at, kind: c.kind },
        settings,
        { now: new Date(c.as_of) },
      );
      results[i] = { id: c.id, label: c.label, predicted: a.is_legitimate ? "lead" : "not", passed_filter, score: a.lead_score, reason: a.score_reason };
      failedInARow = 0;
    } catch (err) {
      results[i] = { id: c.id, label: c.label, predicted: "error", passed_filter, score: null, reason: null, error: String(err) };
      // Several failures in a row means the model went away (e.g. Ollama stopped): stop instead of
      // recording hundreds of errors and saving a run that would skew the next comparison.
      if (++failedInARow >= 5) aborted = String(err);
    }
    done++;
    if (done % 10 === 0 || done === cases.length) {
      const secs = (Date.now() - started) / 1000;
      const left = Math.round((secs / done) * (cases.length - done) / 60);
      process.stdout.write(`\r${done}/${cases.length} classified${done < cases.length ? `, about ${left} min left` : ""}     `);
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log("\n");
if (aborted) {
  console.error(`Stopped after ${done} of ${cases.length}: 5 posts in a row failed to classify, so the model is probably unreachable.\n${aborted}\nNothing was saved. Fix the model (e.g. start the app or ollama serve) and run again.`);
  process.exit(1);
}

// Metrics. "AI" judges the classifier alone; "pipeline" also counts leads the keyword filter would drop.
function metrics(predict: (r: EvalResult) => boolean) {
  const scored = results.filter((r) => r.predicted !== "error");
  const tp = scored.filter((r) => r.label === "lead" && predict(r)).length;
  const fp = scored.filter((r) => r.label === "not" && predict(r)).length;
  const fn = scored.filter((r) => r.label === "lead" && !predict(r)).length;
  const tn = scored.filter((r) => r.label === "not" && !predict(r)).length;
  const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
  return { tp, fp, fn, tn, accuracy: pct(tp + tn, scored.length), precision: pct(tp, tp + fp), recall: pct(tp, tp + fn) };
}
const ai = metrics((r) => r.predicted === "lead");
const pipeline = metrics((r) => r.predicted === "lead" && r.passed_filter);
const errors = results.filter((r) => r.predicted === "error");
console.log("                accuracy  precision  recall   (TP FP FN TN)");
for (const [name, m] of [["AI", ai], ["pipeline", pipeline]] as const) {
  console.log(`${name.padEnd(14)}  ${m.accuracy.padStart(8)}  ${m.precision.padStart(9)}  ${m.recall.padStart(6)}   (${m.tp} ${m.fp} ${m.fn} ${m.tn})`);
}
if (errors.length) console.log(`\n${errors.length} case(s) failed to classify, e.g. ${errors[0].error}`);

const caseById = new Map(cases.map((c) => [c.id, c]));
const preview = (id: string) => caseById.get(id)!.text.replace(/\s+/g, " ").slice(0, 140);
const show = (title: string, list: EvalResult[]) => {
  if (!list.length) return;
  console.log(`\n${title} (${list.length}):`);
  for (const r of list) {
    const c = caseById.get(r.id)!;
    console.log(`  ${r.id.slice(0, 8)} [${(c.channel ?? c.source).slice(0, 24)}] ${preview(r.id)}`);
    console.log(`           → ${r.predicted.toUpperCase()} ${r.score ?? ""}: ${(r.reason ?? r.error ?? "").slice(0, 160)}`);
  }
};
show("Missed leads (labeled lead, AI said not)", results.filter((r) => r.label === "lead" && r.predicted === "not"));
show("Leads the keyword filter would drop", results.filter((r) => r.label === "lead" && !r.passed_filter));
show("False leads (labeled not, AI said lead)", results.filter((r) => r.label === "not" && r.predicted === "lead"));

// Compare with the previous run on the cases both evaluated.
mkdirSync(EVAL_RUNS_DIR, { recursive: true });
const previousFile = readdirSync(EVAL_RUNS_DIR).filter((f) => f.endsWith(".json")).sort().at(-1);
if (previousFile) {
  const previous: { results: EvalResult[] } = JSON.parse(readFileSync(path.join(EVAL_RUNS_DIR, previousFile), "utf8"));
  const before = new Map(previous.results.map((r) => [r.id, r]));
  const fixed: string[] = [], broke: string[] = [];
  for (const r of results) {
    const b = before.get(r.id);
    if (!b || b.predicted === r.predicted || r.predicted === "error" || b.predicted === "error") continue;
    (r.predicted === r.label ? fixed : broke).push(r.id);
  }
  console.log(`\nCompared with ${previousFile}: ${fixed.length} fixed, ${broke.length} newly wrong`);
  for (const id of broke) console.log(`  newly wrong ${id.slice(0, 8)}: ${preview(id)}`);
  for (const id of fixed) console.log(`  fixed       ${id.slice(0, 8)}: ${preview(id)}`);
}

const runFile = path.join(EVAL_RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(runFile, JSON.stringify({
  ran_at: new Date().toISOString(),
  model: process.env.LLM_MODEL || "(default)",
  settings: settings === set.settings ? "saved" : "current",
  cases: cases.length,
  ai, pipeline,
  minutes: Math.round((Date.now() - started) / 600) / 100,
  results,
}, null, 2) + "\n");
console.log(`\nSaved ${runFile}`);

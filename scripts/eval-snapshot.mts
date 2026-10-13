// Freezes the current lead / not-a-lead labels in the database into an evaluation set, so future
// versions of the classifier can be measured against the same posts (`npm run eval`).
//
// Usage: npm run eval:snapshot              (add new posts to the set; existing cases keep their labels)
//        npm run eval:snapshot -- --relabel (also update existing cases to the database's current labels)
//
// The set lives in data/eval/lead-eval.json (EVAL_SET to change it). It contains real posts, so it
// stays out of git like the database. Each case keeps the date it was first judged (`as_of`), so
// "has the event already passed?" is answered the same way on every run. The business settings
// are saved too; the eval uses them unless told to use the current ones.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db/client";
import { getSettings } from "@/lib/db/settings";
import { EVAL_SET_PATH, type EvalCase, type EvalSet } from "./eval-types.mts";

type Row = {
  id: string; source: string; source_channel: string | null; external_id: string; url: string | null; post_text: string;
  author_name: string | null; posted_at: string | null; post_kind: "post" | "listing"; is_legitimate: number;
  score_reason: string | null; review: "correct" | "wrong" | null; created_at: string;
};

const relabel = process.argv.includes("--relabel");
const rows = db().prepare("select * from leads order by created_at").all() as Row[];
const existing: EvalSet | null = existsSync(EVAL_SET_PATH) ? JSON.parse(readFileSync(EVAL_SET_PATH, "utf8")) : null;
const byId = new Map((existing?.cases ?? []).map((c) => [c.id, c]));

let added = 0, relabeled = 0;
for (const row of rows) {
  const label = row.is_legitimate ? "lead" : "not";
  const labelSource = row.review === "wrong" ? "corrected" : row.review === "correct" ? "confirmed" : "accepted";
  const current = byId.get(row.id);
  if (current) {
    if (relabel && current.label !== label) {
      current.label = label;
      current.label_source = labelSource;
      relabeled++;
    }
    continue;
  }
  const c: EvalCase = {
    id: row.id,
    label,
    label_source: labelSource,
    source: row.source,
    channel: row.source_channel,
    kind: row.post_kind,
    posted_at: row.posted_at,
    as_of: row.created_at,
    url: row.url,
    author_name: row.author_name,
    text: row.post_text,
    note: row.score_reason,
  };
  byId.set(row.id, c);
  added++;
}

const now = new Date().toISOString();
const set: EvalSet = {
  version: 1,
  description:
    "LeadScout classifier evaluation set: saved posts with their human-checked lead / not-a-lead labels. " +
    "label_source: corrected = a person flipped the AI's decision; confirmed = a person marked it right; " +
    "accepted = the AI's decision, accepted when the set was made.",
  created_at: existing?.created_at ?? now,
  updated_at: now,
  settings: existing?.settings ?? (await getSettings()),
  cases: [...byId.values()],
};
mkdirSync(path.dirname(EVAL_SET_PATH), { recursive: true });
writeFileSync(EVAL_SET_PATH, JSON.stringify(set, null, 2) + "\n");

const leads = set.cases.filter((c) => c.label === "lead").length;
const count = (s: EvalCase["label_source"]) => set.cases.filter((c) => c.label_source === s).length;
console.log(`${EVAL_SET_PATH}: ${set.cases.length} cases (${leads} leads, ${set.cases.length - leads} not leads)`);
console.log(`labels: ${count("corrected")} corrected, ${count("confirmed")} confirmed, ${count("accepted")} accepted`);
console.log(`this run: ${added} added${relabel ? `, ${relabeled} relabeled` : ""}`);

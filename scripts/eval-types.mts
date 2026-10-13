import path from "node:path";
import type { BusinessSettings } from "@/lib/types";

export const EVAL_SET_PATH = process.env.EVAL_SET || path.join(process.cwd(), "data", "eval", "lead-eval.json");
export const EVAL_RUNS_DIR = path.join(path.dirname(EVAL_SET_PATH), "runs");

export interface EvalCase {
  id: string;
  label: "lead" | "not";
  /** corrected: a person flipped the AI; confirmed: a person marked it right; accepted: the AI's call, accepted as is. */
  label_source: "corrected" | "confirmed" | "accepted";
  source: string;
  channel: string | null;
  kind: "post" | "listing";
  posted_at: string | null;
  /** When the post was first judged; used as "today" so past-event checks stay stable. */
  as_of: string;
  url: string | null;
  author_name: string | null;
  text: string;
  /** The reason given when it was labeled, for context. */
  note: string | null;
}

export interface EvalSet {
  version: 1;
  description: string;
  created_at: string;
  updated_at: string;
  settings: BusinessSettings;
  cases: EvalCase[];
}

export interface EvalResult {
  id: string;
  label: "lead" | "not";
  predicted: "lead" | "not" | "error";
  /** Would the keyword filter have sent it to the AI at all? */
  passed_filter: boolean;
  score: number | null;
  reason: string | null;
  error?: string;
}

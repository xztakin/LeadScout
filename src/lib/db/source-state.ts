import "server-only";
import { db } from "./client";
import { assertColumns, decodeRow, encodeRow } from "./rows";
import type { SourceState } from "@/lib/types";

const COLUMNS = [
  "source_id", "cursor", "last_run_at", "last_success_at", "last_error",
  "last_fetched", "last_matched", "last_created",
];

export async function listSourceStates(): Promise<SourceState[]> {
  return db()
    .prepare("select * from source_state")
    .all()
    .map((row) => decodeRow<SourceState>(row, { json: ["cursor"] }));
}

/** Inserts or updates a source's state; only the given fields change. */
export async function saveSourceState(state: Partial<SourceState> & { source_id: string }): Promise<void> {
  const row = encodeRow(state);
  const columns = Object.keys(row);
  assertColumns(columns, COLUMNS);
  const updates = columns.filter((c) => c !== "source_id");
  db()
    .prepare(
      `insert into source_state (${columns.join(", ")}) values (${columns.map((c) => `@${c}`).join(", ")})
       on conflict (source_id) do ${updates.length ? `update set ${updates.map((c) => `${c} = excluded.${c}`).join(", ")}` : "nothing"}`,
    )
    .run(row);
}

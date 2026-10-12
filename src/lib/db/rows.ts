/** Conversions between app objects and SQLite rows (JSON text for arrays/objects, 0/1 for booleans). */

type SqlValue = string | number | bigint | null;

export function encodeRow(object: Record<string, unknown>): Record<string, SqlValue> {
  const row: Record<string, SqlValue> = {};
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined) continue;
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
      row[key] = value;
    } else if (typeof value === "boolean") {
      row[key] = value ? 1 : 0;
    } else {
      row[key] = JSON.stringify(value);
    }
  }
  return row;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** Decodes the given JSON and boolean columns of a row in place. */
export function decodeRow<T>(
  row: unknown,
  { json = [], booleans = [] }: { json?: string[]; booleans?: string[] },
): T {
  const record = row as Record<string, unknown>;
  for (const column of json) {
    if (column in record) record[column] = parseJson(record[column], record[column] === null ? null : []);
  }
  for (const column of booleans) {
    if (column in record) record[column] = Boolean(record[column]);
  }
  return record as T;
}

/** Only these names may be used as column names in dynamically built statements. */
export function assertColumns(columns: string[], allowed: readonly string[]) {
  const bad = columns.filter((column) => !allowed.includes(column));
  if (bad.length) throw new Error(`Unknown column(s): ${bad.join(", ")}`);
}

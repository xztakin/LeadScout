/**
 * Typo-tolerant phrase matching for the pre-AI filter, so "makup", "make-up", "mackeup",
 * "hairstylest", "weding", "reccomendations", "makeupartist" or "quinceñera" still match.
 *
 * Words are compared after lowercasing, removing accents and punctuation. Each term is compared
 * against single words and against 2-3 adjacent words joined together ("make up" → "makeup"), with
 * an edit allowance by length: 0 for ≤ 4 letters (so "hair" doesn't match "fair", "glam" doesn't
 * match "gram"), 1 for 5-7, 2 for 8+. Swapped letters count as one edit. Long terms (6+ letters)
 * also match inside longer words ("makeupartist" contains "makeup").
 */

export function normalizeWords(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "") // accents: quinceañera → quinceanera
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Edit distance with transpositions (optimal string alignment), stopping early past `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = new Array(b.length + 1).fill(0);
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, prev2[j - 2] + 1);
      row.push(value);
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return max + 1;
    prev2.splice(0, prev2.length, ...prev);
    prev = row;
  }
  return prev[b.length];
}

const allowance = (length: number) => (length <= 4 ? 0 : length <= 7 ? 1 : 2);

export interface PhraseMatcher {
  test(text: string): boolean;
  /** The first term that matched, for logs and tests. */
  find(text: string): string | null;
}

/**
 * Matches any of `terms` (single words or phrases) in a text, tolerating typos and spacing.
 * Non-letter terms (emoji like 💄) are matched literally. A term starting with "=" must match
 * exactly (no typo allowance), for words with common lookalikes (e.g. "=hiring" vs "hiking").
 */
export function phraseMatcher(terms: string[]): PhraseMatcher {
  const literal = terms.filter((t) => t.trim() && normalizeWords(t).length === 0);
  const compiled = terms
    .map((term) => {
      const exact = term.startsWith("=");
      const clean = exact ? term.slice(1) : term;
      return { term: clean, joined: normalizeWords(clean).join(""), exact };
    })
    .filter((t) => t.joined.length > 0);

  const find = (text: string): string | null => {
    for (const emoji of literal) if (text.includes(emoji.trim())) return emoji;
    const words = normalizeWords(text);
    // Candidates: each word, and 2-3 adjacent words joined ("make up" → "makeup").
    const candidates = new Set<string>();
    for (let i = 0; i < words.length; i++) {
      candidates.add(words[i]);
      // Plurals: "updos" matches "updo", "looks" matches "look".
      if (words[i].length > 3 && words[i].endsWith("s")) candidates.add(words[i].slice(0, -1));
      if (i + 1 < words.length) candidates.add(words[i] + words[i + 1]);
      if (i + 2 < words.length) candidates.add(words[i] + words[i + 1] + words[i + 2]);
    }
    for (const { term, joined, exact } of compiled) {
      const max = exact ? 0 : allowance(joined.length);
      for (const candidate of candidates) {
        if (candidate === joined) return term;
        if (max > 0 && editDistance(candidate, joined, max) <= max) return term;
        // "makeupartist" contains "makeup"; only for longer terms, inside single longer words.
        if (!exact && joined.length >= 6 && candidate.length > joined.length && candidate.includes(joined)) return term;
      }
    }
    return null;
  };
  return { test: (text) => find(text) !== null, find };
}

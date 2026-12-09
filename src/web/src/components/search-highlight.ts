import type { MatchRange } from "./jump-items.js";

/** Index-mapped case fold: `ranges[i]` is the original `[start, end)` that produced folded code unit `i`. */
interface Folded {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

/**
 * Lower-cases one code point. When lower-casing expands it (e.g. "İ" → "i̇"), the added combining
 * marks are dropped so "İstanbul" still matches "istanbul".
 */
function foldCodePoint(character: string): string {
  const lower = character.toLowerCase();
  if (lower.length === character.length) return lower;
  const stripped = lower.normalize("NFD").replace(/\p{M}/gu, "");
  return stripped === "" ? lower : stripped;
}

function fold(text: string): Folded {
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  for (const character of text) {
    const lower = foldCodePoint(character);
    const end = index + character.length;
    for (let unit = 0; unit < lower.length; unit++) { starts.push(index); ends.push(end); }
    folded += lower;
    index = end;
  }
  return { text: folded, starts, ends };
}

/** Distinct folded query terms: runs of Unicode letters/digits; quotes and operators are ignored. */
export function searchTerms(query: string): string[] {
  const runs = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = [...new Set(runs.map((run) => fold(run).text))];
  if (terms.length <= 1) return terms;
  return terms.filter((term) => Array.from(term).length >= 2);
}

/**
 * Sorted, merged `[start, end)` ranges of `text` (indexing the original string) where any query term
 * occurs, case-insensitively. Terms shorter than two characters are ignored unless the query is one term.
 */
export function searchTermRanges(text: string, query: string): MatchRange[] {
  const terms = searchTerms(query);
  if (terms.length === 0 || text === "") return [];
  const folded = fold(text);
  const found: [number, number][] = [];
  for (const term of terms) {
    for (let at = folded.text.indexOf(term); at !== -1; at = folded.text.indexOf(term, at + 1)) {
      found.push([folded.starts[at]!, folded.ends[at + term.length - 1]!]);
    }
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of found) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

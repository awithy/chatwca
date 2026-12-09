import type { AppSection } from "./AppSidebar.js";
import type { RecentConversation } from "./recent-conversations.js";

/** Half-open `[start, end)` character ranges of `text` that matched the query. */
export type MatchRange = readonly [start: number, end: number];

export interface FuzzyMatch {
  /** Higher is better. Only comparable between matches of the same query. */
  readonly score: number;
  readonly ranges: readonly MatchRange[];
}

const PREFIX = 4_000;
const WORD_START = 3_000;
const SUBSTRING = 2_000;
const SUBSEQUENCE = 0;

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text[index - 1]!;
  const current = text[index]!;
  return !/[\p{L}\p{N}]/u.test(previous) || (/\p{Ll}/u.test(previous) && /\p{Lu}/u.test(current));
}

/** Lower-cases without changing length (e.g. "İ" stays), so match ranges index the original text. */
function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  return Array.from(text, (character) => {
    const folded = character.toLowerCase();
    return folded.length === character.length ? folded : character;
  }).join("");
}

function mergeRanges(ranges: readonly MatchRange[]): MatchRange[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** Substring tiers first (prefix, word start, anywhere), then an in-order subsequence. */
function matchToken(token: string, text: string, lower: string): FuzzyMatch | null {
  let wordStart = -1;
  for (let index = lower.indexOf(token); index !== -1; index = lower.indexOf(token, index + 1)) {
    if (index === 0) return { score: PREFIX - text.length, ranges: [[0, token.length]] };
    if (wordStart === -1 && isWordStart(text, index)) wordStart = index;
  }
  if (wordStart !== -1) return { score: WORD_START - wordStart, ranges: [[wordStart, wordStart + token.length]] };
  const index = lower.indexOf(token);
  if (index !== -1) return { score: SUBSTRING - index, ranges: [[index, index + token.length]] };

  // Subsequence scores always stay below SUBSTRING. Jumping ahead to word starts usually scores
  // better but can strand later characters, so plain greedy is the fallback.
  const plain = subsequence(token, text, lower, false);
  if (plain === null) return null;
  const preferred = subsequence(token, text, lower, true);
  return preferred !== null && preferred.score > plain.score ? preferred : plain;
}

/** Greedy in-order subsequence: rewards word starts and runs, penalises gaps. */
function subsequence(token: string, text: string, lower: string, preferWordStarts: boolean): FuzzyMatch | null {
  const ranges: MatchRange[] = [];
  let quality = 0;
  let from = 0;
  let previous = -2;
  for (const character of token) {
    let found = lower.indexOf(character, from);
    if (found === -1) return null;
    if (preferWordStarts && found !== previous + 1) {
      for (let candidate = found; candidate !== -1; candidate = lower.indexOf(character, candidate + 1)) {
        if (isWordStart(text, candidate)) { found = candidate; break; }
      }
    }
    if (found === previous + 1) quality += 8;
    else if (isWordStart(text, found)) quality += 10;
    else quality += 1;
    if (previous >= 0) quality -= Math.min(found - previous - 1, 10);
    ranges.push([found, found + character.length]);
    previous = found + character.length - 1;
    from = found + character.length;
  }
  return { score: SUBSEQUENCE + Math.min(quality, SUBSTRING - 1), ranges: mergeRanges(ranges) };
}

/**
 * Case-insensitive fuzzy match of `query` against `text`. An empty query matches everything with
 * score 0. A multi-word query matches when the whole phrase does, or else when every word does
 * (in any order); the phrase always outranks separate words.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const normalized = foldCase(query.trim().replace(/\s+/g, " "));
  if (normalized === "") return { score: 0, ranges: [] };
  const lower = foldCase(text);
  const tokens = normalized.split(" ");
  if (tokens.length === 1) return matchToken(normalized, text, lower);
  if (lower.includes(normalized)) return matchToken(normalized, text, lower);
  const matches: FuzzyMatch[] = [];
  for (const token of tokens) {
    const match = matchToken(token, text, lower);
    if (match === null) return null;
    matches.push(match);
  }
  // Separate words rank like their weakest word, one tier below a phrase match.
  const score = Math.min(...matches.map((match) => match.score)) - 1_000;
  return { score, ranges: mergeRanges(matches.flatMap((match) => match.ranges)) };
}

/** Splits `text` into alternating plain and matched parts for highlighting. */
export function highlightParts(text: string, ranges: readonly MatchRange[]): { readonly text: string; readonly match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let cursor = 0;
  for (const [start, end] of mergeRanges(ranges)) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false });
    parts.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}

interface JumpWorkspace {
  readonly id: string;
  readonly name: string;
}

export interface JumpSectionEntry {
  readonly id: AppSection;
  readonly label: string;
}

export type JumpOption<S> =
  | { readonly kind: "conversation"; readonly id: string; readonly label: string; readonly ranges: readonly MatchRange[]; readonly conversation: RecentConversation<S> }
  | { readonly kind: "workspace"; readonly id: string; readonly label: string; readonly ranges: readonly MatchRange[]; readonly workspace: JumpWorkspace }
  | { readonly kind: "section"; readonly id: string; readonly label: string; readonly ranges: readonly MatchRange[]; readonly section: AppSection }
  | { readonly kind: "search"; readonly id: string; readonly label: string; readonly ranges: readonly MatchRange[]; readonly query: string };

export interface JumpGroup<S> {
  readonly id: "recent" | "workspaces" | "sections" | "search";
  readonly label: string;
  readonly options: readonly JumpOption<S>[];
}

export interface JumpInput<S> {
  readonly query: string;
  /** Newest first; non-runnable conversations are left out. */
  readonly conversations: readonly RecentConversation<S>[];
  readonly workspaces: readonly JumpWorkspace[];
  readonly sections: readonly JumpSectionEntry[];
  readonly searchEnabled: boolean;
  /** Most conversation options shown. */
  readonly conversationLimit?: number;
}

export const JUMP_CONVERSATION_LIMIT = 8;

export function conversationLabel(conversation: { readonly title: string }): string {
  return conversation.title.trim() || "Untitled conversation";
}

/** Filters and ranks by score; ties keep their input order (recency for conversations). */
function rank<T>(items: readonly T[], query: string, label: (item: T) => string): { item: T; match: FuzzyMatch }[] {
  return items
    .flatMap((item, index) => {
      const match = fuzzyMatch(query, label(item));
      return match === null ? [] : [{ item, match, index }];
    })
    .sort((a, b) => b.match.score - a.match.score || a.index - b.index)
    .map(({ item, match }) => ({ item, match }));
}

/**
 * The Jump to… groups (design doc D9): Recent conversations, Workspaces and sections, then, when
 * Global Search is enabled and the query is not empty, "Search messages for “…”" last.
 * Empty groups are omitted.
 */
export function buildJumpGroups<S>({
  query,
  conversations,
  workspaces,
  sections,
  searchEnabled,
  conversationLimit = JUMP_CONVERSATION_LIMIT,
}: JumpInput<S>): JumpGroup<S>[] {
  const groups: JumpGroup<S>[] = [];
  const recent = rank(conversations.filter((conversation) => conversation.runnable), query, conversationLabel)
    .slice(0, conversationLimit)
    .map(({ item, match }): JumpOption<S> => ({
      kind: "conversation",
      id: `conversation-${item.workspaceId}-${item.id}`,
      label: conversationLabel(item),
      ranges: match.ranges,
      conversation: item,
    }));
  if (recent.length > 0) groups.push({ id: "recent", label: "Recent", options: recent });

  const matchedWorkspaces = rank(workspaces, query, (workspace) => workspace.name).map(({ item, match }): JumpOption<S> => ({
    kind: "workspace",
    id: `workspace-${item.id}`,
    label: item.name,
    ranges: match.ranges,
    workspace: item,
  }));
  if (matchedWorkspaces.length > 0) groups.push({ id: "workspaces", label: "Workspaces", options: matchedWorkspaces });

  const matchedSections = rank(sections, query, (section) => section.label).map(({ item, match }): JumpOption<S> => ({
    kind: "section",
    id: `section-${item.id}`,
    label: item.label,
    ranges: match.ranges,
    section: item.id,
  }));
  if (matchedSections.length > 0) groups.push({ id: "sections", label: "Go to", options: matchedSections });

  const text = query.trim();
  if (searchEnabled && text !== "") {
    groups.push({
      id: "search",
      label: "Search",
      options: [{ kind: "search", id: "search-messages", label: `Search messages for “${text}”`, ranges: [], query: text }],
    });
  }
  return groups;
}

import { Value } from "@sinclair/typebox/value";
import { MessageAuthorSchema, type MessageAuthor } from "../shared/message-author.js";
import { isPiEntryId } from "./fork-target.js";

export const AUTHOR_CUSTOM_TYPE = "chatwca.message-author.v1";
export interface SubmissionIdentity {
  readonly submissionId: string;
  readonly author: MessageAuthor;
}
export interface AuthorMetadata extends SubmissionIdentity {
  readonly version: 1;
  readonly targetEntryId: string;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function authorMetadata(submissionId: string, targetEntryId: string, author: MessageAuthor): AuthorMetadata {
  if (!uuid.test(submissionId) || !isPiEntryId(targetEntryId) || !Value.Check(MessageAuthorSchema, author)) throw new Error("Invalid submission metadata");
  return Object.freeze({ version: 1, submissionId, targetEntryId, author: Object.freeze(structuredClone(author)) });
}
/** Imported metadata is untrusted. Duplicates (even identical), conflicts and malformed
 * target rows poison only that target. No directory lookups, inferred backfill or raw diagnostics. */
export function resolveMessageAuthors(entries: readonly unknown[]): ReadonlyMap<string, AuthorMetadata> {
  const targets = new Set<string>();
  const entryCounts = new Map<string, number>();
  const seen = new Set<string>();
  const invalid = new Set<string>();
  const submissions = new Map<string, string>();
  const result = new Map<string, AuthorMetadata>();
  for (const value of entries) {
    const e = record(value);
    if (typeof e?.id === "string") entryCounts.set(e.id, (entryCounts.get(e.id) ?? 0) + 1);
    if (e?.type === "message" && typeof e.id === "string" && isPiEntryId(e.id) && record(e.message)?.role === "user") targets.add(e.id);
  }
  for (const target of targets) if (entryCounts.get(target) !== 1) targets.delete(target);
  for (const value of entries) {
    const e = record(value);
    if (e?.type !== "custom" || e.customType !== AUTHOR_CUSTOM_TYPE) continue;
    const data = record(e.data);
    const target = data?.targetEntryId;
    if (typeof target !== "string" || !targets.has(target)) continue;
    if (seen.has(target)) invalid.add(target);
    seen.add(target);
    if (!data || Object.keys(data).sort().join() !== "author,submissionId,targetEntryId,version" || data.version !== 1 ||
      typeof data.submissionId !== "string" || !uuid.test(data.submissionId) || !Value.Check(MessageAuthorSchema, data.author)) {
      invalid.add(target); continue;
    }
    const previous = submissions.get(data.submissionId);
    if (previous !== undefined && previous !== target) { invalid.add(previous); invalid.add(target); }
    submissions.set(data.submissionId, target);
    result.set(target, authorMetadata(data.submissionId, target, data.author));
  }
  for (const target of invalid) result.delete(target);
  return result;
}

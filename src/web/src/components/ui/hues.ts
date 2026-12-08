import type { MessageAuthor } from "../../../../shared/protocol.js";

/** Issues palette for avatars and tiles. Red is excluded: it signals danger. */
export const hues = ["#7c8cff", "#4cc38a", "#f0b45a", "#b48cff", "#5fa8ff", "#5fc8c0"] as const;

/** FNV-1a hash of the key, mapped onto the palette. Hash ids, never display names. */
export function stableHue(key: string): string {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return hues[(hash >>> 0) % hues.length]!;
}

export function authorHueKey(author: MessageAuthor | undefined): string {
  if (author?.kind === "user") return `user:${author.userId}`;
  if (author?.kind === "job") return `job:${author.jobId}`;
  return "unknown";
}

export function initials(name: string): string {
  const [first] = name.trim().normalize();
  return first === undefined ? "?" : first.toUpperCase();
}

import type { MessageAuthor } from "../../../shared/message-author.js";

/** Author snapshots are server supplied, never guessed from text or current account. */
export function authorLabel(author: MessageAuthor | undefined): string {
  switch (author?.kind) {
    case "user": return author.username;
    case "job": return `Scheduled job: ${author.jobName}`;
    case "unknown":
    case undefined: return "Unknown user";
  }
}

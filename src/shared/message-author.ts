import { type Static, Type } from "@sinclair/typebox";

import { JobIdentifierSchema, JobNameSchema } from "./jobs.js";

const accountIdentifier = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?![\\s\\S])" });
/** Submission-time display snapshots, not principals, roles or authorization grants. */
export const MessageAuthorSchema = Type.Union([
  Type.Object({ kind: Type.Literal("user"), userId: accountIdentifier, username: accountIdentifier }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("job"), jobId: JobIdentifierSchema, jobName: JobNameSchema }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("unknown") }, { additionalProperties: false }),
]);
export type MessageAuthor = Static<typeof MessageAuthorSchema>;

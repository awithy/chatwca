import { type Static, Type } from "@sinclair/typebox";

const identifier = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?![\\s\\S])" });
export const AccountSummarySchema = Type.Object({
  id: identifier,
  username: identifier,
  role: Type.Union([Type.Literal("admin"), Type.Literal("user")]),
}, { additionalProperties: false });
export type AccountSummary = Static<typeof AccountSummarySchema>;

// Byte limits and exact Unicode/password validation also apply in the verifier.
export const LoginRequestSchema = Type.Object({
  username: identifier,
  password: Type.String({ minLength: 1, maxLength: 1024 }),
}, { additionalProperties: false });

export const AuthSessionResponseSchema = Type.Object({
  user: AccountSummarySchema,
  expiresAt: Type.Integer({ minimum: 0 }),
  csrfToken: Type.String({ pattern: "^[A-Za-z0-9_-]{43}(?![\\s\\S])" }),
  capabilities: Type.Object({ canAdminister: Type.Boolean() }, { additionalProperties: false }),
}, { additionalProperties: false });
export type AuthSessionResponse = Static<typeof AuthSessionResponseSchema>;

export const AccountDirectoryResponseSchema = Type.Object({
  accounts: Type.Array(AccountSummarySchema, { maxItems: 1000 }),
}, { additionalProperties: false });
export type AccountDirectoryResponse = Static<typeof AccountDirectoryResponseSchema>;

export const AuthHttpErrorCodeSchema = Type.Union([
  Type.Literal("authentication_required"),
  Type.Literal("invalid_credentials"),
  Type.Literal("forbidden"),
  Type.Literal("invalid_request"),
  Type.Literal("request_too_large"),
  Type.Literal("unsupported_media_type"),
  Type.Literal("login_throttled"),
  Type.Literal("auth_unavailable"),
]);
export type AuthHttpErrorCode = Static<typeof AuthHttpErrorCodeSchema>;
export const AuthHttpErrorResponseSchema = Type.Object({
  error: Type.Object({ code: AuthHttpErrorCodeSchema }, { additionalProperties: false }),
}, { additionalProperties: false });

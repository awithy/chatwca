import { randomBytes } from "node:crypto";

import { argon2id, hash, verify } from "argon2";

/** One supported profile keeps verification cost bounded and dummy work equivalent. */
export const PASSWORD_PROFILE = Object.freeze({
  type: argon2id,
  version: 0x13,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  hashLength: 32,
});
export const MAX_PASSWORD_BYTES = 1_024;

export function isValidPasswordInput(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PASSWORD_BYTES) return false;
  const utf8 = Buffer.from(value, "utf8");
  // Reject unpaired surrogates: UTF-8 encoding must not silently replace input.
  return utf8.byteLength <= MAX_PASSWORD_BYTES && utf8.toString("utf8") === value;
}

/** Validate before calling native code; never allow PHC-controlled unbounded work. */
export function isSupportedPasswordHash(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 256) return false;
  const match = /^\$argon2id\$v=19\$m=65536,t=3,p=1\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/.exec(value);
  if (!match || match[0] !== value) return false;
  // Buffer's decoder alone is permissive. Require canonical unpadded base64.
  return [match[1]!, match[2]!].every((part) =>
    Buffer.from(part, "base64").toString("base64").replace(/=+$/, "") === part
  );
}

export async function hashPassword(password: string): Promise<string> {
  if (!isValidPasswordInput(password)) {
    throw new Error(`Password must contain between 1 and ${MAX_PASSWORD_BYTES} UTF-8 bytes`);
  }
  return hash(password, { ...PASSWORD_PROFILE, salt: randomBytes(16) });
}

/** Server-only primitive. Admission limits belong in LoginVerifier, not native queues. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  if (!isSupportedPasswordHash(passwordHash) || !isValidPasswordInput(password)) return false;
  return verify(passwordHash, password);
}

import { open, realpath } from "node:fs/promises";
import path from "node:path";

import { isSupportedPasswordHash } from "./passwords.js";

export const MAX_ACCOUNTS_FILE_BYTES = 1024 * 1024;
export const MAX_ACCOUNTS = 1_000;
// Strict end anchor: JavaScript $ also matches before a terminal newline.
export const ACCOUNT_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?![\s\S])/;

export type AccountRole = "admin" | "user";
export interface Principal {
  readonly id: string;
  readonly username: string;
  readonly role: AccountRole;
}

export class AuthConfigurationError extends Error {
  override readonly name = "AuthConfigurationError";
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** Immutable startup directory. Hashes are private fields, never safe account projections. */
export class AccountDirectory {
  readonly #byId = new Map<string, Principal>();
  readonly #byUsername = new Map<string, Principal>();
  readonly #hashes = new Map<string, string>();

  constructor(document: unknown) {
    if (!record(document) || !exactKeys(document, ["version", "users"]) || document.version !== 1 ||
      !Array.isArray(document.users) || document.users.length === 0 || document.users.length > MAX_ACCOUNTS) {
      throw new AuthConfigurationError("Invalid account document: expected version 1 and a nonempty bounded users array");
    }
    for (const entry of document.users) {
      if (!record(entry) || !exactKeys(entry, ["id", "username", "role", "passwordHash"]) ||
        typeof entry.id !== "string" || !ACCOUNT_IDENTIFIER.test(entry.id) ||
        typeof entry.username !== "string" || !ACCOUNT_IDENTIFIER.test(entry.username) ||
        (entry.role !== "admin" && entry.role !== "user") || !isSupportedPasswordHash(entry.passwordHash)) {
        // Deliberately exclude submitted values, JSON parser diagnostics, and causes.
        throw new AuthConfigurationError("Invalid account record or unsupported Argon2id password profile");
      }
      if (this.#byId.has(entry.id) || this.#byUsername.has(entry.username)) {
        throw new AuthConfigurationError("Duplicate account ID or username");
      }
      const principal: Principal = Object.freeze({ id: entry.id, username: entry.username, role: entry.role });
      this.#byId.set(principal.id, principal);
      this.#byUsername.set(principal.username, principal);
      this.#hashes.set(principal.username, entry.passwordHash);
    }
    if (![...this.#byId.values()].some((account) => account.role === "admin")) {
      throw new AuthConfigurationError("At least one admin account is required");
    }
  }

  findById(id: string): Principal | undefined { return this.#byId.get(id); }
  findByUsername(username: string): Principal | undefined { return this.#byUsername.get(username); }
  list(): readonly Principal[] { return Object.freeze([...this.#byId.values()]); }

  /** Only the server's login verifier may consume this; never return it through an API. */
  passwordHashForUsername(username: string): string | undefined { return this.#hashes.get(username); }
}

export interface LoadedAccounts {
  readonly directory: AccountDirectory;
  /** Both names must be protected: a symlink alias and its canonical target may differ. */
  readonly configuredPath: string;
  readonly canonicalPath: string;
}

export async function loadAccountsFile(filename: string, processCwd = process.cwd()): Promise<LoadedAccounts> {
  if (!filename || filename.trim() !== filename) {
    throw new AuthConfigurationError("CHATWCA_USERS_FILE must be a nonempty path without surrounding whitespace");
  }
  const configuredPath = path.resolve(processCwd, filename);
  let canonicalPath: string;
  let document: unknown;
  try {
    canonicalPath = await realpath(configuredPath);
    const file = await open(canonicalPath, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_ACCOUNTS_FILE_BYTES) throw new Error();
      // A bounded read remains bounded if the file grows after stat().
      const buffer = Buffer.alloc(MAX_ACCOUNTS_FILE_BYTES + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await file.read(buffer, total, buffer.length - total, null);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (total > MAX_ACCOUNTS_FILE_BYTES) throw new Error();
      document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total)));
    } finally {
      await file.close();
    }
  } catch {
    throw new AuthConfigurationError("Cannot read a bounded, valid JSON account file");
  }
  return Object.freeze({ directory: new AccountDirectory(document), configuredPath, canonicalPath });
}

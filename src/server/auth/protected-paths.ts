import { realpathSync, statSync } from "node:fs";
import path from "node:path";

import { canonicalPathsOverlap } from "../sandbox/admission.js";
import type { SandboxConfig } from "../sandbox/config.js";
import { AuthConfigurationError } from "./accounts.js";

function failure(): AuthConfigurationError {
  // Neither paths nor filesystem diagnostics belong in public configuration errors.
  return new AuthConfigurationError("Authentication file path protection failed");
}

/** Canonicalize even an as-yet nonexistent served directory through its existing ancestors. */
function canonicalIfPresent(target: string): string {
  let candidate = path.resolve(target);
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(candidate), ...missing.reverse());
    } catch (error) {
      if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") throw error;
      const parent = path.dirname(candidate);
      if (parent === candidate) throw error;
      missing.push(path.basename(candidate));
      candidate = parent;
    }
  }
}

/**
 * Server-only startup identity, not account data or an authorization grant.
 * Retargeting an alias requires restart; atomic replacement at the same canonical
 * filename is allowed. Revalidate at path admission, not just at configuration load.
 */
export class AuthFileProtection {
  readonly #configured: string;
  readonly #canonical: string;
  readonly #alias: string;
  readonly #paths: readonly string[];

  constructor(filename: string, processCwd = process.cwd()) {
    try {
      if (!filename || filename.trim() !== filename || filename.includes("\0")) throw failure();
      this.#configured = path.resolve(processCwd, filename);
      this.#canonical = realpathSync(this.#configured);
      // Preserve the directory entry of a file symlink even when an ancestor
      // directory is itself an alias. Protecting only the final target misses it.
      this.#alias = path.join(realpathSync(path.dirname(this.#configured)), path.basename(this.#configured));
      if (!statSync(this.#canonical).isFile()) throw failure();
      this.#paths = Object.freeze([...new Set([this.#configured, this.#alias, this.#canonical])]);
    } catch {
      throw failure();
    }
  }

  paths(): readonly string[] {
    try {
      if (realpathSync(this.#configured) !== this.#canonical ||
          realpathSync(this.#canonical) !== this.#canonical ||
          path.join(realpathSync(path.dirname(this.#configured)), path.basename(this.#configured)) !== this.#alias ||
          !statSync(this.#canonical).isFile()) throw failure();
      return this.#paths;
    } catch {
      throw failure();
    }
  }

  /** Deny exact paths, descendants and parent grants, including symlink aliases. */
  assertNoExposure(exposedPaths: readonly string[]): void {
    try {
      const protectedPaths = this.paths();
      for (const exposed of exposedPaths) {
        for (const candidate of [path.resolve(exposed), canonicalIfPresent(exposed)]) {
          if (protectedPaths.some((protectedPath) => canonicalPathsOverlap(candidate, protectedPath))) throw failure();
        }
      }
    } catch {
      throw failure();
    }
  }

  assertSandboxSafe(config: Readonly<SandboxConfig>, managedEgress = false): void {
    this.paths();
    if (config.mode === "disabled") return;
    // These implicit host binds are as important as administrator-selected mounts.
    this.assertNoExposure([
      "/usr",
      ...(managedEgress ? ["/etc/ssl/certs"] : []),
      ...config.readOnlyMounts.flatMap((mount) => [mount.source, mount.destination]),
    ]);
    try {
      for (const mount of config.readOnlyMounts) {
        if (realpathSync(mount.source) !== mount.source) throw failure();
      }
    } catch {
      throw failure();
    }
  }
}

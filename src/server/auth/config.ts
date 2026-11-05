import path from "node:path";

import { AuthConfigurationError } from "./accounts.js";

export interface AuthConfig {
  readonly usersFile: string;
  readonly publicOrigin: string;
  readonly cookieSecure: boolean;
}

/** Standalone until transport integration; no anonymous/default-account mode exists. */
export function loadAuthConfig(
  environment: NodeJS.ProcessEnv = process.env,
  processCwd = process.cwd(),
): Readonly<AuthConfig> {
  const filename = environment.CHATWCA_USERS_FILE;
  if (!filename || filename.trim() !== filename) {
    throw new AuthConfigurationError("CHATWCA_USERS_FILE is required and must not have surrounding whitespace");
  }
  const rawOrigin = environment.CHATWCA_PUBLIC_ORIGIN;
  let origin: URL;
  try {
    if (!rawOrigin || rawOrigin.trim() !== rawOrigin) throw new Error();
    origin = new URL(rawOrigin);
    if ((origin.protocol !== "https:" && origin.protocol !== "http:") ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
      // Reject normalized-away paths, empty queries/fragments, and noncanonical authority syntax.
      (rawOrigin !== origin.origin && rawOrigin !== `${origin.origin}/`)) throw new Error();
  } catch {
    throw new AuthConfigurationError("CHATWCA_PUBLIC_ORIGIN must be a canonical HTTP(S) origin without credentials, path, query, or fragment");
  }
  const explicit = environment.CHATWCA_COOKIE_SECURE;
  if (explicit !== undefined && explicit !== "true" && explicit !== "false") {
    throw new AuthConfigurationError("CHATWCA_COOKIE_SECURE must be true or false");
  }
  const cookieSecure = explicit === undefined ? origin.protocol === "https:" : explicit === "true";
  if (origin.protocol === "https:" && !cookieSecure) {
    throw new AuthConfigurationError("HTTPS public origins require Secure cookies");
  }
  if (origin.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
    throw new AuthConfigurationError("HTTP is supported only for explicit local loopback development");
  }
  return Object.freeze({ usersFile: path.resolve(processCwd, filename), publicOrigin: origin.origin, cookieSecure });
}

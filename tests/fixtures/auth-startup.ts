import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { Server } from "node:net";
import path from "node:path";

import { loadAuthConfig, type AuthConfig } from "../../src/server/auth/config.js";
import { accountDocument } from "./auth.js";

/** Explicit synthetic proxy authority; the real listener remains on an ephemeral port. */
export const AUTH_STARTUP_ORIGIN = "http://localhost:12345";

/** Account material is public test-only input, never loaded from the operator's environment. */
export function createStartupAuth(root: string): Readonly<AuthConfig> {
  const directory = path.join(root, "synthetic-operator");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, "accounts.json");
  writeFileSync(filename, JSON.stringify(accountDocument()), { mode: 0o600 });
  return loadAuthConfig({ CHATWCA_USERS_FILE: filename, CHATWCA_PUBLIC_ORIGIN: AUTH_STARTUP_ORIGIN });
}

/** Native HTTP preserves the configured proxy Host while connecting to the ephemeral listener. */
export async function loginStartupAdmin(httpServer: Server): Promise<Readonly<Record<string, string>>> {
  const address = httpServer.address();
  if (address === null || typeof address === "string") throw new Error("Test server must be listening");
  const { port } = address;
  const headers = { Host: new URL(AUTH_STARTUP_ORIGIN).host, Origin: AUTH_STARTUP_ORIGIN };
  const cookie = await new Promise<string>((resolve, reject) => {
    const login = request({ hostname: "127.0.0.1", port, path: "/api/auth/login", method: "POST",
      headers: { ...headers, "Content-Type": "application/json" } }, (response) => {
      response.resume();
      response.once("end", () => {
        const value = response.headers["set-cookie"]?.[0]?.split(";")[0];
        if (response.statusCode !== 200 || !value) reject(new Error("Synthetic administrator login failed"));
        else resolve(value);
      });
      response.once("error", reject);
    });
    login.once("error", reject);
    login.end(JSON.stringify({ username: "admin", password: "test-password" }));
  });
  return Object.freeze({ ...headers, Cookie: cookie });
}

export async function startupHttpResponse(
  httpServer: Server,
  pathname: string,
  headers: Readonly<Record<string, string>>,
): Promise<Response> {
  const address = httpServer.address();
  if (address === null || typeof address === "string") throw new Error("Test server must be listening");
  return new Promise((resolve, reject) => {
    const read = request({ hostname: "127.0.0.1", port: address.port, path: pathname, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve(new Response(Buffer.concat(chunks).toString("utf8"), { status: response.statusCode ?? 500 })));
      response.once("error", reject);
    });
    read.once("error", reject);
    read.end();
  });
}

export async function startupHttpStatus(
  httpServer: Server,
  pathname: string,
  headers: Readonly<Record<string, string>>,
): Promise<number> {
  return (await startupHttpResponse(httpServer, pathname, headers)).status;
}

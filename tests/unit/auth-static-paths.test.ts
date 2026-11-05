import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import express from "express";
import { afterEach, describe, expect, it } from "vitest";

import { AuthFileProtection } from "../../src/server/auth/protected-paths.js";
import { serveWebApp } from "../../src/server/static.js";

const roots: string[] = [];
const servers: Server[] = [];
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-auth-static-"));
  roots.push(root);
  const web = path.join(root, "web");
  await mkdir(web);
  const credentials = path.join(root, "users.json");
  await writeFile(credentials, "credential material");
  await writeFile(path.join(web, "index.html"), "public login shell");
  const protection = new AuthFileProtection(credentials);
  const app = express();
  serveWebApp(app, web, protection);
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { root, web, credentials, protection, origin };
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("public static assets cannot serve authentication material", () => {
  it("serves public assets and SPA routes, but not leaf or parent-directory symlink aliases", async () => {
    const { root, web, credentials, origin } = await setup();
    await symlink(credentials, path.join(web, "accounts.json"));
    await symlink(root, path.join(web, "parent-alias"));
    expect(await (await fetch(`${origin}/`)).text()).toBe("public login shell");
    expect(await (await fetch(`${origin}/login`)).text()).toBe("public login shell");
    for (const url of ["/accounts.json", "/%61ccounts.json", "/parent-alias/users.json"]) {
      const response = await fetch(`${origin}${url}`);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("credential");
    }
  });

  it("checks fallback index aliases and authentication identity again on each request", async () => {
    const { web, credentials, origin } = await setup();
    await unlink(path.join(web, "index.html"));
    await symlink(credentials, path.join(web, "index.html"));
    const fallback = await fetch(`${origin}/login`);
    expect(fallback.status).toBe(404);
    expect(await fallback.text()).not.toContain("credential");
    await unlink(credentials);
    expect((await fetch(`${origin}/anything`)).status).toBe(404);
  });

  it("rejects serving a root that contains credentials, including root aliases", async () => {
    const { root, protection } = await setup();
    const alias = path.join(root, "root-alias");
    await symlink(root, alias);
    for (const web of [root, alias]) expect(() => serveWebApp(express(), web, protection)).toThrow();
  });
});

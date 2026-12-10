import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import test from "node:test";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";

// Resolve through Pi, so these checks exercise the actual upstream dependency
// graph rather than a separately installed direct test dependency.
const piEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const piRequire = createRequire(piEntry);

/** @param {(root: string) => Promise<void>} run */
async function fixture(run) {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-dependency-compat-"));
  try {
    const files = ["extensions/alpha.ts", "extensions/beta.js", "extensions/private.ts",
      "skills/allowed/SKILL.md", "skills/private/SKILL.md", "prompts/alpha.md", "prompts/private.md",
      "themes/alpha.json", "themes/private.json"];
    for (const file of files) {
      const target = path.join(root, "package", file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.endsWith("SKILL.md") ? "---\nname: fixture\ndescription: compatibility fixture\n---\nOffline only.\n" : "{}");
    }
    await mkdir(path.join(root, "agent"));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * @param {string} root
 * @param {{ extensions?: string[], skills?: string[], prompts?: string[], themes?: string[] }} filter
 * @param {typeof DefaultPackageManager} [Manager]
 */
function resources(root, filter, Manager = DefaultPackageManager) {
  const manager = new Manager({ cwd: root, agentDir: path.join(root, "agent"),
    settingsManager: SettingsManager.inMemory({ packages: [{ source: path.join(root, "package"), ...filter }] }),
    builtinExtensions: [] });
  return manager.resolve();
}

/**
 * @param {string} root
 * @param {Awaited<ReturnType<DefaultPackageManager["resolve"]>>["extensions"]} entries
 */
function enabled(root, entries) {
  return entries.filter((entry) => entry.enabled).map((entry) => path.relative(path.join(root, "package"), entry.path)).sort();
}

test("the pinned Pi SDK resolves upstream security fixes without application overrides", async () => {
  const pi = JSON.parse(await readFile(new URL("../package.json", piEntry), "utf8"));
  const minimatch = piRequire("minimatch/package.json");
  const undici = piRequire("undici/package.json");
  assert.equal(pi.version, "1.5.0");
  assert.equal(minimatch.version, "11.0.3");
  assert.equal(undici.version, "8.12.3");
  const application = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  // Keep any application overrides scoped away from the Pi dependency graph.
  // The math plugins still declare KaTeX 0.16; use the patched direct version
  // instead (GHSA-238p-pmpm-9mq7).
  assert.deepEqual(application.overrides ?? {}, {
    "micromark-extension-math": { katex: "$katex" },
    "rehype-katex": { katex: "$katex" },
  });
});

test("Pi package filters retain globstar, braces, extglob and ordered exclusions", async () => {
  await fixture(async (root) => {
    const resolved = await resources(root, {
      extensions: ["extensions/**/@(alpha|beta|private).{ts,js}", "!**/private.*", "!**/beta.*",
        "+extensions/beta.js", "+extensions/private.ts", "-extensions/private.ts"],
      prompts: ["**/*.md", "!**/private.md"], themes: ["**/*.json", "!**/private.json"],
    });
    assert.deepEqual(enabled(root, resolved.extensions), ["extensions/alpha.ts", "extensions/beta.js"]);
    assert.equal(resolved.extensions.find((entry) => entry.path.endsWith("private.ts"))?.enabled, false);
    assert.deepEqual(enabled(root, resolved.prompts), ["prompts/alpha.md"]);
    assert.deepEqual(enabled(root, resolved.themes), ["themes/alpha.json"]);
  });
});

test("Pi skill parent-name filters and explicit empty resource filters remain closed", async () => {
  await fixture(async (root) => {
    const resolved = await resources(root, { extensions: [], skills: ["allowed"], prompts: [], themes: [] });
    assert.deepEqual(enabled(root, resolved.skills), ["skills/allowed/SKILL.md"]);
    assert.equal(resolved.skills.find((entry) => entry.path.includes("/private/"))?.enabled, false);
    for (const kind of /** @type {const} */ (["extensions", "prompts", "themes"])) {
      assert.ok(resolved[kind].length > 0);
      assert.deepEqual(enabled(root, resolved[kind]), []);
    }
  });
});

async function bundledServices() {
  const base = new URL("./bundle/", piEntry);
  const sources = await Promise.all(["cli-runtime.js", "rpc-entry.js"].map((file) => readFile(new URL(file, base), "utf8")));
  const chunks = sources.map((source) => source.match(/import\{configureHttpDispatcher,main\}from"([^"]+)"/)?.[1]);
  assert.ok(chunks[0], "actual packaged CLI dispatcher import must be found");
  assert.equal(chunks[1], chunks[0], "CLI and RPC must use the same inspected runtime chunk");
  return import(new URL(chunks[0], base).href);
}

test("the actual packaged CLI/RPC resource matcher retains filters and denies excluded skills", async () => {
  const bundled = await bundledServices();
  await fixture(async (root) => {
    const resolved = await resources(root, {
      extensions: ["extensions/**/@(alpha|beta|private).{ts,js}", "!**/private.*"],
      skills: ["allowed"], prompts: [], themes: [],
    }, bundled.DefaultPackageManager);
    assert.deepEqual(enabled(root, resolved.extensions), ["extensions/alpha.ts", "extensions/beta.js"]);
    assert.deepEqual(enabled(root, resolved.skills), ["skills/allowed/SKILL.md"]);
    assert.deepEqual(enabled(root, resolved.prompts), []);
    assert.deepEqual(enabled(root, resolved.themes), []);
  });
});

for (const implementation of ["SDK", "packaged CLI/RPC"]) {
  test(`Pi's actual ${implementation} HTTP dispatcher handles compressed JSON, streams, excessive encodings and aborts`, { timeout: 10_000 }, async () => {
    const { configureHttpDispatcher } = implementation === "SDK"
      ? await import(new URL("./core/http-dispatcher.js", piEntry).href) : await bundledServices();
    const undici = await import(pathToFileURL(piRequire.resolve("undici")).href);
    const previous = undici.getGlobalDispatcher();
    const previousNoProxy = process.env.no_proxy;
    // Never send the synthetic loopback requests through an ambient operator proxy.
    process.env.no_proxy = "127.0.0.1";
    const server = createServer((request, response) => {
      if (request.url === "/json") {
        response.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
        response.end(gzipSync(JSON.stringify({ offline: true })));
      } else if (request.url === "/encodings") {
        response.writeHead(200, { "Content-Encoding": Array(6).fill("gzip").join(", ") });
        response.end("synthetic excessive encoding response");
      } else if (request.url === "/stream") {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write("data: first\n\n");
        response.end("data: last\n\n");
      } else {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write("data: waiting\n\n");
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
    let dispatcher;
    try {
      configureHttpDispatcher(5_000);
      dispatcher = undici.getGlobalDispatcher();
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const base = `http://127.0.0.1:${address.port}`;
      const json = await fetch(`${base}/json`);
      assert.deepEqual(await json.json(), { offline: true });
      const stream = await fetch(`${base}/stream`);
      assert.equal(await stream.text(), "data: first\n\ndata: last\n\n");
      await assert.rejects(async () => {
        const excessive = await fetch(`${base}/encodings`);
        await excessive.text();
      });
      assert.deepEqual(await (await fetch(`${base}/json`)).json(), { offline: true }, "dispatcher remains usable after rejecting excessive encodings");
      const controller = new AbortController();
      const pending = await fetch(`${base}/pending`, { signal: controller.signal });
      const body = pending.text();
      controller.abort();
      await assert.rejects(body, { name: "AbortError" });
    } finally {
      undici.setGlobalDispatcher(previous);
      if (previousNoProxy === undefined) delete process.env.no_proxy;
      else process.env.no_proxy = previousNoProxy;
      await dispatcher?.close();
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve(undefined)));
    }
  });
}

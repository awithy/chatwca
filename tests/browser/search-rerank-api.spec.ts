import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { getCurrentTools, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "../../src/server/config.js";
import { startChatWcaServer } from "../../src/server/index.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { SearchQueryService } from "../../src/server/search/query.js";
import { SearchService } from "../../src/server/search/service.js";
import { workspaceSourceRevision } from "../../src/server/search/session-source.js";
import type { SearchIndexerStatus } from "../../src/server/search/indexer.js";
import type { SearchCandidate } from "../../src/server/search/retrieval.js";
import { accountDocument } from "../fixtures/auth.js";
import { fakeSearchVector } from "../fixtures/search-ollama.js";
import { REPOSITORY_SPACE } from "../fixtures/search-repository.js";
import { searchCandidate } from "../fixtures/search-retrieval.js";

// The built app, HTTP search/auth/config/status routes, service/query/reranker,
// pinned Pi runtime and WebSocket navigation compose on a disposable real startup.
// Only search-cache/embedding/provider IO is synthetic: SQLite, workspaces, auth,
// registry, history discovery and native Pi JSONL reopen all use production code.
const cleanup: Array<() => Promise<void>> = [];
const idle: SearchIndexerStatus = { state: "idle", pending: false, workspaceId: null, startedAt: null, completedAt: null, lastSucceededAt: 123,
  progress: { workspaces: 0, discovered: 0, published: 0, unchanged: 0, failed: 0, deleted: 0, removedWorkspaces: 0 }, errorCount: 0, errors: [] };
async function fixture(page: Page, provider: "openai" | "openai-codex" = "openai", timeout = 2_000) {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-browser-rerank-"));
  cleanup.push(async () => { rmSync(root, { recursive: true, force: true }); });
  const agent = path.join(root, "pi");
  mkdirSync(agent);
  const usersFile = path.join(root, "synthetic-accounts.json");
  writeFileSync(usersFile, JSON.stringify(accountDocument()), { mode: 0o600 });
  // Reserve an ephemeral port before startup so the configured exact public origin
  // matches the browser's real authority; never relax Host/Origin enforcement.
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  const base = `http://127.0.0.1:${String(port)}`;
  const faux = fauxProvider({ provider, api: provider === "openai" ? "openai-responses" : "openai-codex-responses", tokensPerSecond: 100_000 });
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null,
    modelsStorePath: path.join(root, "models.json"), refreshOnCreate: false });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false }); await runtime.getAvailable();
  const config = loadConfig({ CHATWCA_HOST: "127.0.0.1", CHATWCA_PORT: String(port),
    CHATWCA_DATA_DIR: path.join(root, "data"), PI_CODING_AGENT_DIR: agent, CHATWCA_SHUTDOWN_GRACE_MS: "100",
    CHATWCA_SANDBOX_MODE: "disabled", CHATWCA_SEARCH_MODE: "optional",
    CHATWCA_SEARCH_DATABASE_URL: "postgresql://synthetic:private@127.0.0.1:1/cache",
    CHATWCA_SEARCH_RERANK_TIMEOUT_MS: String(timeout) });
  const candidates: SearchCandidate[] = [];
  let search!: SearchService;
  const server = await startChatWcaServer({ loadConfiguration: () => config,
    loadAuthConfiguration: () => ({ usersFile, publicOrigin: base, cookieSecure: false }),
    serverVersion: "synthetic-browser",
    createWorkspaceRepository: (connection, loaded) => {
      const ids = ["one", "two"];
      const workspaces = new WorkspaceRepository(connection, { uuid: () => {
        const id = ids.shift(); if (!id) throw new Error("Unexpected workspace creation"); return id;
      }, policy: { mode: loaded.sandbox.mode, workspaceRoots: [], dataDirectory: loaded.dataDir,
        piAgentDirectory: agent, readOnlyMounts: [],
        ...(loaded.authFileProtection ? { authFileProtection: loaded.authFileProtection } : {}),
      }, searchMode: loaded.search.mode });
      for (const [i, id] of ["one", "two"].entries()) {
        const cwd = path.join(root, id); mkdirSync(cwd);
        const row = workspaces.create({ name: `Synthetic ${id}`, path: cwd, sessionStorage: "workspace", securityProfile: "unrestricted" });
        const candidate = searchCandidate(i + 1, { workspaceId: row.id, workspaceName: row.name, sourceRevision: workspaceSourceRevision(row, agent),
          text: i === 0 ? "Synthetic alpha <script>plain text</script>" : "Synthetic beta", title: i === 0 ? "Alpha conversation" : "Beta conversation" });
        candidates.push(candidate);
        // Native Pi file shape with stable message IDs, consumed by real history
        // resolution and PiRuntimeFactory.open, not protocol-shaped state objects.
        if (!row.sessionDirectory) throw new Error("Workspace session directory missing");
        const manager = SessionManager.create(cwd, row.sessionDirectory, { id: candidate.sessionId });
        const file = manager.getSessionFile(); if (!file) throw new Error("Native seed path missing");
        const timestamp = new Date().toISOString();
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, [
          { type: "session", version: 3, id: candidate.sessionId, timestamp, cwd },
          { type: "session_info", id: `name-${i}`, parentId: null, timestamp, name: candidate.title },
          { type: "message", id: candidate.entryId, parentId: `name-${i}`, timestamp,
            message: { role: "user", content: candidate.text, timestamp: Date.now() } },
        ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      }
      return workspaces;
    },
    createSearchService: (settings) => {
      search = new SearchService({ ...settings,
        getRerankContext: () => ({ runtime, globalDefaults: { defaultProvider: provider, defaultModel: faux.getModel().id } }),
        createResources: (reranker) => {
          const queries = new SearchQueryService({ registrations: settings.registrations, piAgentDirectory: agent,
            repository: { retrieve: async (request) => {
              const scoped = candidates.filter((candidate) => request.scopes.some((scope) => scope.workspaceId === candidate.workspaceId));
              return { lexical: scoped, vector: request.vector ? scoped : [] };
            } },
            embeddings: { embedSearchQuery: async () => ({ space: REPOSITORY_SPACE, embedding: fakeSearchVector() }) }, ...(reranker ? { reranker } : {}) });
          return { queries, reads: { read: async () => { throw new Error("Unexpected cached read"); } },
            indexer: { status: () => idle, requestRefresh: () => {}, close: async () => {} }, checkSchema: async () => {},
            readCounts: async () => ({ documents: 2, chunks: 2 }), close: async () => { queries.close(); } };
        } });
      return search;
    },
    createRuntimeFactory: async (_loaded, service) => PiRuntimeFactory.create({ modelRuntime: runtime,
      strictModelRuntime: runtime, agentDir: agent, ...(service ? { search: service } : {}),
      sessionOptions: () => ({ model: faux.getModel() }),
      serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
        resourceLoaderOptions: { noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
    }),
  });
  cleanup.push(() => server.shutdown());
  await expect.poll(() => search.capability().state).toBe("ready");
  // Default Playwright storage belongs to a different fixture origin. Discard it:
  // this server must issue its own genuine Argon2-verified session through HTTP.
  await page.context().clearCookies();
  await page.goto(base);
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Global Search", exact: true }).click();
  await expect(page.getByText("Local search ready", { exact: true })).toBeVisible();
  return { faux, runtime, base };
}
async function submit(page: Page, query = "synthetic evidence") {
  await page.getByLabel("Query", { exact: true }).fill(query);
  await page.getByLabel("Query", { exact: true }).press("Enter");
}
test.afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

for (const provider of ["openai", "openai-codex"] as const) {
  test(`real API/${provider} applies reranking, opts out, filters scope and opens the exact message`, async ({ page }) => {
    const f = await fixture(page, provider);
    f.faux.setResponses([(context) => {
      expect(getCurrentTools(context.messages)).toEqual([]);
      expect(JSON.parse(context.messages.find((message) => message.role === "user")!.content as string)).toEqual({ query: "synthetic evidence", candidates: [
        { id: "c0", role: "user", text: "Synthetic alpha <script>plain text</script>" }, { id: "c1", role: "user", text: "Synthetic beta" },
      ] });
      return fauxAssistantMessage('["c1","c0"]');
    }]);
    const toggle = page.getByRole("checkbox", { name: "Pi reranking", exact: true });
    await expect(toggle).toBeChecked();
    await submit(page);
    const results = page.getByRole("region", { name: "Search results" });
    await expect(results).toContainText("Pi reranking applied");
    await expect(results).toContainText("Local hybrid search");
    await expect(page.locator(".search-result h3")).toHaveText(["Beta conversation", "Alpha conversation"]);
    expect(f.faux.state.callCount).toBe(1);
    await page.getByRole("button", { name: "Open matching message" }).first().click();
    await expect(page.locator('[data-entry-id="entry-2"]')).toBeFocused();
    await expect(page.locator('[data-entry-id="entry-2"]')).toHaveClass(/is-search-match/);
    await page.getByRole("button", { name: "Back to search results" }).click();
    await expect(results).toContainText("Pi reranking applied");
    await toggle.uncheck(); await submit(page);
    await expect(results).toContainText("Local ordering — Pi reranking off");
    await expect(page.locator(".search-result h3")).toHaveText(["Alpha conversation", "Beta conversation"]);
    await expect(results.locator("script")).toHaveCount(0);
    expect(f.faux.state.callCount).toBe(1);
    await page.getByLabel("Workspace", { exact: true }).selectOption("two");
    await toggle.check(); await submit(page);
    await expect(results).toContainText("Local ordering — too few matches to rerank");
    await expect(page.locator(".search-result h3")).toHaveText(["Beta conversation"]);
    expect(f.faux.state.callCount).toBe(1);
  });
}

test("real API malformed ordering, own timeout and unavailable auth visibly retain local results", async ({ page }) => {
  const f = await fixture(page, "openai", 200);
  const results = page.getByRole("region", { name: "Search results" });
  f.faux.setResponses([fauxAssistantMessage("private malformed diagnostic")]);
  await submit(page);
  await expect(results).toContainText("Local fallback — Pi returned an invalid ordering");
  await expect(page.locator(".search-result h3")).toHaveText(["Alpha conversation", "Beta conversation"]);
  await expect(page.getByText("private malformed diagnostic")).toHaveCount(0);
  let signal: AbortSignal | undefined;
  f.faux.setResponses([(_context, options) => { signal = options?.signal; return new Promise(() => {}); }]);
  await submit(page, "timeout evidence");
  await expect(results).toContainText("Local fallback — Pi reranking timed out");
  expect(signal?.aborted).toBe(true);
  // Pi-provider credential availability is only a local snapshot. Simulate losing
  // provider auth, not the genuine application session or any account/auth files;
  // the real authenticated request must still return cached local ordering.
  f.runtime.hasConfiguredAuth = () => false;
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Global Search", exact: true }).click();
  await expect(page.getByText(/Currently unavailable; local results remain usable/)).toBeVisible();
  await submit(page);
  await expect(results).toContainText("Local fallback — Pi reranking is unavailable");
  await expect(page.locator(".search-result h3")).toHaveText(["Alpha conversation", "Beta conversation"]);
  expect(f.faux.state.callCount).toBe(2);
  expect((await page.request.get(`${f.base}/api/health`)).status()).toBe(200);
});

test("real browser cancellation, supersession and navigation abort Pi IO without relabeling retained results", async ({ page }) => {
  const f = await fixture(page);
  f.faux.setResponses([fauxAssistantMessage('["c1","c0"]')]);
  await submit(page, "retained evidence");
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results).toContainText("Pi reranking applied");
  const signals: (AbortSignal | undefined)[] = [];
  const replies: ((message: ReturnType<typeof fauxAssistantMessage>) => void)[] = [];
  const blocked = (_context: unknown, options: { signal?: AbortSignal } | undefined) => {
    signals.push(options?.signal);
    return new Promise<ReturnType<typeof fauxAssistantMessage>>((resolve) => replies.push(resolve));
  };
  f.faux.setResponses([blocked, blocked, blocked]);
  await submit(page, "cancel evidence");
  await expect.poll(() => signals.length).toBe(1);
  await page.getByRole("button", { name: "Cancel search" }).click();
  await expect.poll(() => signals[0]?.aborted).toBe(true);
  await submit(page, "superseded evidence");
  await expect.poll(() => signals.length).toBe(2);
  await page.getByRole("checkbox", { name: "Pi reranking", exact: true }).uncheck();
  await submit(page, "local evidence");
  await expect.poll(() => signals[1]?.aborted).toBe(true);
  await expect(results).toContainText("Local ordering — Pi reranking off");
  await page.getByRole("checkbox", { name: "Pi reranking", exact: true }).check();
  await submit(page, "navigation evidence");
  await expect.poll(() => signals.length).toBe(3);
  await page.getByRole("button", { name: "Conversations", exact: true }).click();
  await expect.poll(() => signals[2]?.aborted).toBe(true);
  for (const reply of replies) reply(fauxAssistantMessage('["c1","c0"]'));
  await page.getByRole("button", { name: "Global Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Results for “local evidence”" })).toBeVisible();
  await expect(results).toContainText("Local ordering — Pi reranking off");
  await expect(page.getByRole("checkbox", { name: "Pi reranking", exact: true })).toBeChecked();
  expect(f.faux.state.callCount).toBe(4);
});

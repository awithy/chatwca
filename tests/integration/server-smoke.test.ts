import { symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { authenticatedTransport, barrier, PNG_BASE64, type Cleanup } from "../fixtures/authenticated-transport.js";

const cleanups: Cleanup[] = [];
const startServer = () => authenticatedTransport(cleanups, { env: {
  CHATWCA_MAX_IMAGES: "3", CHATWCA_MAX_IMAGE_BYTES: "1024", CHATWCA_MAX_TOTAL_IMAGE_BYTES: "2048",
  CHATWCA_SEARCH_DATABASE_URL: "postgresql://search:search-private-password@127.0.0.1:1/chatwca_search",
  CHATWCA_SEARCH_OLLAMA_URL: "http://127.0.0.1:1/private-ollama",
} });
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });

async function rejectedUpgradeStatus(socket: WebSocket): Promise<number> {
  return new Promise((resolve, reject) => {
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      if (response.statusCode === undefined) reject(new Error("Upgrade rejection omitted an HTTP status"));
      else resolve(response.statusCode);
    });
    socket.once("open", () => { socket.terminate(); reject(new Error("Expected rejected upgrade")); });
    socket.once("error", reject);
  });
}

describe("authenticated server shell", () => {
  it("serves only minimal public health and an authenticated browser-safe role configuration", async () => {
    const f = await startServer();
    const health = await f.http("/api/health", {});
    expect(health.status).toBe(200); expect(await health.json()).toEqual({ ready: true });
    expect((await f.http("/api/config", f.authority)).status).toBe(401);
    expect((await f.http("/api/unknown", f.authority)).status).toBe(401);
    expect((await f.http("/api/unknown")).status).toBe(404);
    const response = await f.http("/api/config");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ role: "admin", config: {
      maxImages: 3, maxImageBytes: 1024, maxTotalImageBytes: 2048,
      search: { mode: "disabled", available: false, state: "disabled", rerankAvailable: false },
      sandbox: {
        mode: "disabled", selectableProfiles: ["unrestricted"], functionalProbeSucceeded: false,
        remoteProviderWarning: "Workspace content may still be sent to the configured model provider.",
      },
      httpTools: [],
      jobs: {
        schedulerAvailable: true, hooksAvailable: false, scriptRoots: [], minIntervalMinutes: 1, maxIntervalMinutes: 525_600,
        supportedTimeZones: expect.arrayContaining(["UTC"]),
        hostAuthorityWarning: "Pre-run and post-run scripts run on the host with the ChatWCA service user's authority. Configure only trusted scripts.",
        unattendedUsageWarning: "Scheduled prompts run unattended and may incur provider costs or disclose readable workspace content to the configured model provider.",
      },
      managedEgress: {
        mode: "disabled", selectablePolicies: ["isolated"],
        policySets: [{ id: "default", label: "Default", allowedDomainPatterns: [], allowedPorts: [80, 443] }],
        allowedDomainPatterns: [], deniedDomainPatterns: [], allowedPorts: [80, 443],
        supportedProtocols: ["http", "https-connect", "websocket", "websocket-secure", "socks5-tcp"],
        denyNonPublicAddresses: true, tlsInterception: false, functionalProbeSucceeded: false,
        disclosureWarning: "Tools may transmit workspace content to configured destinations. Workspace content may also be sent to the configured model provider.",
      },
    } });
    for (const secret of [f.root, "accounts.json", "search-private-password", "private-ollama", "$argon2", "csrfToken"]) {
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });

  it("serves genuine canonical message/workspace images with private headers and denies unsafe paths", async () => {
    const f = await startServer(); const admin = await f.connect(); const workspace = f.createWorkspace();
    const conversation = await f.createConversation(admin, workspace.id);
    const bytes = Buffer.from(PNG_BASE64, "base64");
    writeFileSync(path.join(workspace.path, "generated.png"), bytes);
    symlinkSync(f.authConfig.usersFile, path.join(workspace.path, "credentials.png"));
    const record = f.registry.get(conversation.id);
    if (!record) throw new Error("Missing real runtime");
    // Native Pi tool-result storage is the authority for canonical generated images.
    const entryId = record.session.sessionManager.appendMessage({ role: "toolResult", toolCallId: "image-tool",
      toolName: "synthetic-image", content: [{ type: "image", mimeType: "image/png", data: PNG_BASE64 }], isError: false, timestamp: Date.now() });
    const messagePath = `/api/conversations/${conversation.id}/messages/${entryId}/images/0`;
    const workspacePath = `/api/conversations/${conversation.id}/workspace-images?path=generated.png`;
    for (const pathname of [messagePath, workspacePath]) {
      expect((await f.http(pathname, f.authority)).status).toBe(401);
      const response = await f.http(pathname);
      expect(response.status).toBe(200); expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    }
    for (const pathname of [messagePath.replace(/\/0$/u, "/1"), messagePath.replace(/\/0$/u, "/-1"),
      `/api/conversations/${conversation.id}/workspace-images?path=credentials.png`,
      `/api/conversations/${conversation.id}/workspace-images?path=${encodeURIComponent(f.authConfig.usersFile)}`,
      `/api/conversations/${conversation.id}/workspace-images?path=../outside.png`]) {
      const response = await f.http(pathname); expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: "not_found" } });
    }
  });

  it("sends no workspace image bytes when logout wins after genuine image IO but before HTTP completion", async () => {
    const f = await startServer(); const client = await f.connect(); const workspace = f.createWorkspace();
    const conversation = await f.createConversation(client, workspace.id);
    writeFileSync(path.join(workspace.path, "delayed.png"), Buffer.from(PNG_BASE64, "base64"));
    const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    const read = f.registry.getWorkspaceImage.bind(f.registry);
    vi.spyOn(f.registry, "getWorkspaceImage").mockImplementationOnce(async (...args) => {
      const image = await read(...args); expect(image?.data).toEqual(Buffer.from(PNG_BASE64, "base64"));
      entered.resolve(); await release.promise; return image;
    });
    const pending = f.http(`/api/conversations/${conversation.id}/workspace-images?path=delayed.png`);
    await entered.promise;
    expect((await f.logout()).status).toBe(204); release.resolve();
    const response = await pending;
    expect(response.status).toBe(401); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: { code: "authentication_required" } });
  });

  it("accepts authenticated exact-origin browser clients and rejects anonymous or missing-origin clients", async () => {
    const f = await startServer(); const first = await f.connect(); const second = await f.connect();
    for (const client of [first, second]) expect(client.messages[0]).toEqual({ type: "ready", serverVersion: "authenticated-transport-test" });
    expect(await rejectedUpgradeStatus(new WebSocket(f.socketUrl, { headers: f.authority }))).toBe(401);
    expect(await rejectedUpgradeStatus(new WebSocket(f.socketUrl, { headers: { Host: f.headers.Host!, Cookie: f.headers.Cookie! } }))).toBe(403);
  });

  it("rejects cross-origin, malformed-origin, Host mismatch, token-query and unrelated upgrades", async () => {
    const f = await startServer();
    for (const origin of ["http://unrelated.example:8787", "not-an-origin"]) {
      expect(await rejectedUpgradeStatus(new WebSocket(f.socketUrl, { headers: { ...f.headers, Origin: origin } }))).toBe(403);
    }
    expect(await rejectedUpgradeStatus(new WebSocket(f.socketUrl, { headers: { ...f.headers, Host: "unrelated.example" } }))).toBe(403);
    expect(await rejectedUpgradeStatus(new WebSocket(`${f.socketUrl}?token=forged`, { headers: f.headers }))).toBe(403);
    expect(await rejectedUpgradeStatus(new WebSocket(f.socketUrl.replace(/\/ws$/u, "/elsewhere"), { headers: f.headers }))).toBe(403);
  });
});

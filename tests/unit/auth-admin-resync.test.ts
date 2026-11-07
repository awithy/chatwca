import { mkdirSync } from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { authenticatedProductionFixture } from "../fixtures/auth-production.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
  vi.restoreAllMocks();
});
type Client = { ws: WebSocket; messages: ServerMessage[] };
type Input<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
let sequence = 0;
async function command(client: Client, input: Input): Promise<ServerMessage> {
  const requestId = `admin-resync-${++sequence}`;
  client.ws.send(JSON.stringify({ ...input, requestId }));
  await expect.poll(() => client.messages.some((message) => "requestId" in message && message.requestId === requestId)).toBe(true);
  return client.messages.find((message) => "requestId" in message && message.requestId === requestId)!;
}
async function fixture() {
  const f = await authenticatedProductionFixture(true);
  cleanup.push(() => f.cleanup());
  return f;
}
async function initialized(...clients: Client[]): Promise<void> {
  for (const client of clients) {
    await expect.poll(() => client.messages.some((message) => message.type === "workspaces" || message.type === "user.workspaces")).toBe(true);
  }
}

describe("admin post-commit resync over actual authenticated HTTP/WS", () => {
  it("preserves authoritative CRUD completions without admin access invalidation and independently refreshes current peer lists", async () => {
    const f = await fixture();
    const admin = f.socket((await f.login("admin")).cookie);
    const peer = f.socket((await f.login("admin")).cookie);
    const user = f.socket((await f.login("alice")).cookie);
    await initialized(admin, peer, user);
    const directory = path.join(f.root, "work", "admin-created"); mkdirSync(directory);
    const created = await command(admin, { type: "workspace.create", name: "Created authoritative workspace", path: directory, sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
    expect(created.type).toBe("workspaces");
    if (created.type !== "workspaces") throw new Error("Expected authoritative workspace create response");
    const workspaceId = created.workspaces.find((workspace) => workspace.name === "Created authoritative workspace")!.id;
    await expect.poll(() => peer.messages.filter((message) => message.type === "workspaces").at(-1)?.workspaces.some((workspace) => workspace.id === workspaceId)).toBe(true);
    expect(admin.messages.some((message) => message.type === "access.changed")).toBe(false);
    expect(peer.messages.some((message) => message.type === "access.changed")).toBe(false);
    expect(user.messages.some((message) => message.type === "access.changed")).toBe(true);
    expect(JSON.stringify(user.messages)).not.toContain("Created authoritative workspace");

    expect(await command(admin, { type: "workspace.update", workspaceId, name: "Renamed authoritative workspace" })).toMatchObject({ type: "workspaces" });
    await expect.poll(() => peer.messages.filter((message) => message.type === "workspaces").at(-1)?.workspaces.find((workspace) => workspace.id === workspaceId)?.name).toBe("Renamed authoritative workspace");
    expect(await command(admin, { type: "workspace.delete", workspaceId })).toMatchObject({ type: "ack", command: "workspace.delete" });
    await expect.poll(() => peer.messages.filter((message) => message.type === "workspaces").at(-1)?.workspaces.some((workspace) => workspace.id === workspaceId)).toBe(false);
    expect(admin.messages.some((message) => message.type === "access.changed")).toBe(false);
    expect(peer.messages.some((message) => message.type === "access.changed")).toBe(false);
    expect(admin.ws.readyState).toBe(WebSocket.OPEN);
    expect(peer.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("still invalidates both member devices after membership revoke/regrant while keeping unaffected admin authority", async () => {
    const f = await fixture();
    const admin = f.socket((await f.login("admin")).cookie);
    const a = f.socket((await f.login("alice")).cookie);
    const b = f.socket((await f.login("alice")).cookie);
    await initialized(admin, a, b);
    expect(await command(admin, { type: "workspace.members.replace", workspaceId: f.memberWorkspace.id, userIds: [] })).toMatchObject({ type: "workspace.members", userIds: [] });
    for (const device of [a, b]) {
      await expect.poll(() => device.messages.filter((message) => message.type === "user.workspaces").at(-1)).toMatchObject({ workspaces: [] });
      expect(device.messages.some((message) => message.type === "access.changed")).toBe(true);
    }
    expect(await command(admin, { type: "workspace.members.replace", workspaceId: f.memberWorkspace.id, userIds: ["member-alice"] })).toMatchObject({ type: "workspace.members", userIds: ["member-alice"] });
    for (const device of [a, b]) {
      await expect.poll(() => device.messages.filter((message) => message.type === "user.workspaces").at(-1)).toMatchObject({ workspaces: [{ id: f.memberWorkspace.id }] });
      expect(device.messages.filter((message) => message.type === "access.changed")).toHaveLength(2);
    }
    expect(admin.messages.some((message) => message.type === "access.changed")).toBe(false);
  });

  it("does not revive a backpressured original admin list receipt after CRUD changes its collection", async () => {
    const f = await fixture();
    const admin = f.socket((await f.login("admin")).cookie);
    await initialized(admin);
    const socket = [...f.server.webSocketServer.clients][0]!;
    let buffered = 100;
    vi.spyOn(socket, "bufferedAmount", "get").mockImplementation(() => buffered);
    const read = vi.spyOn(f.workspaces, "list");
    admin.ws.send(JSON.stringify({ type: "workspace.list", requestId: "stale-original-admin-list" }));
    await expect.poll(() => read.mock.calls.length).toBeGreaterThan(1);
    const closed = new Promise<number>((resolve) => admin.ws.once("close", resolve));
    const directory = path.join(f.root, "work", "independent-create"); mkdirSync(directory);
    const peer = f.socket((await f.login("admin")).cookie); await initialized(peer);
    expect(await command(peer, { type: "workspace.create", name: "Independent current list", path: directory, sessionStorage: "workspace", securityProfile: "workspace-sandboxed" })).toMatchObject({ type: "workspaces" });
    buffered = 0;
    expect(await closed).toBe(4409);
    expect(admin.messages.some((message) => "requestId" in message && message.requestId === "stale-original-admin-list")).toBe(false);
    expect(peer.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("keeps a committed create and independently refreshes a peer but withholds original completion after requester logout", async () => {
    const f = await fixture();
    const credentials = await f.login("admin");
    const admin = f.socket(credentials.cookie);
    const peer = f.socket((await f.login("admin")).cookie); await initialized(admin, peer);
    const original = f.workspaces.create.bind(f.workspaces);
    vi.spyOn(f.workspaces, "create").mockImplementationOnce((...args) => {
      const workspace = original(...args);
      f.sessions.logout(credentials.cookie.split("=")[1]!);
      return workspace;
    });
    const directory = path.join(f.root, "work", "logout-after-commit"); mkdirSync(directory);
    const closed = new Promise<number>((resolve) => admin.ws.once("close", resolve));
    admin.ws.send(JSON.stringify({ type: "workspace.create", requestId: "committed-but-logged-out", name: "Committed peer-visible workspace", path: directory, sessionStorage: "workspace", securityProfile: "workspace-sandboxed" }));
    expect(await closed).toBe(4401);
    await expect.poll(() => peer.messages.filter((message) => message.type === "workspaces").at(-1)?.workspaces.some((workspace) => workspace.name === "Committed peer-visible workspace")).toBe(true);
    expect(f.workspaces.list().some((workspace) => workspace.name === "Committed peer-visible workspace")).toBe(true);
    expect(admin.messages.some((message) => "requestId" in message && message.requestId === "committed-but-logged-out")).toBe(false);
  });
});

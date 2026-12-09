import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { authenticatedProductionFixture } from "../fixtures/auth-production.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const action of cleanup.splice(0).reverse()) await action(); vi.restoreAllMocks(); });
async function fixture(recentRefreshDelayMs = 20) {
  const f = await authenticatedProductionFixture(true, Date.now, [], { recentRefreshDelayMs });
  cleanup.push(() => f.cleanup());
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Client = { ws: WebSocket; messages: ServerMessage[] };
type Recent = Extract<ServerMessage, { type: "history.recent" | "user.history.recent" }>;

type CommandInput<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
let sequence = 0;
async function sendCommand(client: Client, input: CommandInput): Promise<ServerMessage> {
  const requestId = `r-${++sequence}`;
  client.ws.send(JSON.stringify({ ...input, requestId }));
  await expect.poll(() => client.messages.some((message) => "requestId" in message && message.requestId === requestId)).toBe(true);
  return client.messages.find((message) => "requestId" in message && message.requestId === requestId)!;
}
async function opened(clients: Client[]): Promise<void> {
  await Promise.all(clients.map(({ ws }) => ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); })));
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isRecent = (message: ServerMessage): message is Recent => message.type === "history.recent" || message.type === "user.history.recent";
/** Uncorrelated server-pushed refreshes only. */
const pushes = (client: Client): Recent[] => client.messages.filter(isRecent).filter((message) => message.requestId === undefined);
const workspaceIds = (message: Recent) => message.counts.map((count) => count.workspaceId).sort();
const count = (message: Recent, workspaceId: string) => message.counts.find((item) => item.workspaceId === workspaceId)?.conversations;
/** A persisted native Pi session, written straight to the workspace's session directory. */
function seed(f: Fixture, workspaceId: string, text: string, timestamp = Date.now()): string {
  const workspace = f.workspaces.requireAvailable(workspaceId);
  const manager = SessionManager.create(workspace.path, workspace.sessionDirectory!);
  manager.appendMessage({ role: "user", content: text, timestamp });
  return manager.getSessionId();
}
async function connect(f: Fixture) {
  const alice = f.socket((await f.login("alice")).cookie);
  const admin = f.socket((await f.login("admin")).cookie);
  await opened([alice, admin]);
  return { alice, admin };
}
async function subscribe(client: Client, limit = 20): Promise<Recent> {
  const response = await sendCommand(client, { type: "history.recent", limit });
  if (!isRecent(response)) throw new Error(`expected a recent listing, got ${response.type}`);
  return response;
}
/** Prompt a live conversation and wait for its answer to be persisted. */
async function prompt(f: Fixture, client: Client, conversationId: string, text: string): Promise<void> {
  f.faux.setResponses([fauxAssistantMessage(`Answer to ${text}`)]);
  expect(await sendCommand(client, { type: "prompt.submit", conversationId, text, images: [] })).toMatchObject({ type: "ack" });
  await expect.poll(() => f.registry.get(conversationId)?.status).toBe("idle");
}

describe("history.recent over authenticated sockets", () => {
  it("answers each socket with its own role-shaped, membership-filtered listing", async () => {
    const f = await fixture();
    const member = seed(f, f.memberWorkspace.id, "Member conversation", 2_000);
    const privateId = seed(f, f.adminWorkspace.id, "Admin-only conversation", 3_000);
    const foreign = seed(f, f.foreignWorkspace.id, "Foreign conversation", 4_000);
    const { alice, admin } = await connect(f);

    const user = await subscribe(alice);
    expect(user.type).toBe("user.history.recent");
    expect(user.requestId).toBeDefined();
    expect(workspaceIds(user)).toEqual([f.memberWorkspace.id]);
    expect(user.conversations.map((item) => item.id)).toEqual([member]);
    expect(count(user, f.memberWorkspace.id)).toBe(1);
    const serialized = JSON.stringify(user);
    for (const hidden of [f.adminWorkspace.id, f.foreignWorkspace.id, privateId, foreign, "Admin-only", "Foreign conversation", f.memberWorkspace.path]) {
      expect(serialized).not.toContain(hidden);
    }
    for (const item of user.conversations) for (const field of ["sessionFile", "cwd", "owner"]) expect(item).not.toHaveProperty(field);

    const operator = await subscribe(admin);
    expect(operator.type).toBe("history.recent");
    expect(workspaceIds(operator)).toEqual([f.adminWorkspace.id, f.foreignWorkspace.id, f.memberWorkspace.id].sort());
    expect(operator.conversations.map((item) => item.id)).toEqual([foreign, privateId, member]);
    expect((await subscribe(admin, 2)).conversations.map((item) => item.id)).toEqual([foreign, privateId]);

    // A rejected limit is an error, not a listing.
    expect(await sendCommand(alice, { type: "history.recent", limit: 51 } as CommandInput)).toMatchObject({ type: "error", code: "invalid_command" });
  });

  it("pushes refreshed listings to every subscribed socket that may see a member-workspace change", async () => {
    const f = await fixture();
    const { alice, admin } = await connect(f);
    const bystander = f.socket((await f.login("alice")).cookie); await opened([bystander]);
    expect(count(await subscribe(alice), f.memberWorkspace.id)).toBe(0);
    expect(count(await subscribe(admin), f.memberWorkspace.id)).toBe(0);

    const created = await sendCommand(alice, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    if (created.type !== "user.state") throw new Error("expected member state");
    const conversationId = created.conversation.id;
    await prompt(f, alice, conversationId, "Hello");
    const reflects = (client: Client) => pushes(client).some((push) => count(push, f.memberWorkspace.id) === 1 &&
      push.conversations.some((item) => item.id === conversationId && item.messageCount >= 2 && item.title === "Hello"));
    await expect.poll(() => reflects(alice)).toBe(true);
    await expect.poll(() => reflects(admin)).toBe(true);
    for (const push of pushes(alice)) {
      expect(push.type).toBe("user.history.recent");
      expect(workspaceIds(push)).toEqual([f.memberWorkspace.id]);
    }
    for (const push of pushes(admin)) expect(push.type).toBe("history.recent");

    // An admin rename in the member workspace reaches the member too.
    expect(await sendCommand(admin, { type: "conversation.rename", conversationId, title: "Renamed by admin" })).toMatchObject({ type: "state" });
    await expect.poll(() => pushes(alice).some((push) => push.conversations.some((item) => item.id === conversationId && item.title === "Renamed by admin"))).toBe(true);
    // Closing (a lifecycle change with an affected workspace) refreshes both sockets again.
    // The fixture's SessionHistory has no live-status lookup, so listed status is always
    // "closed" here; assert the push itself rather than a status transition.
    await sleep(100);
    const beforeClose = { alice: pushes(alice).length, admin: pushes(admin).length };
    expect(await sendCommand(admin, { type: "conversation.close", conversationId })).toMatchObject({ type: "ack" });
    await expect.poll(() => pushes(alice).length).toBeGreaterThan(beforeClose.alice);
    await expect.poll(() => pushes(admin).length).toBeGreaterThan(beforeClose.admin);
    expect(pushes(alice).at(-1)?.conversations.find((item) => item.id === conversationId)).toMatchObject({ title: "Renamed by admin", status: "closed" });

    // A socket that never asked for Recent is never subscribed.
    expect(bystander.messages.filter(isRecent)).toEqual([]);
  });

  it("never notifies a member about a change in a workspace they cannot access", async () => {
    const f = await fixture();
    const { alice, admin } = await connect(f);
    await subscribe(alice);
    await subscribe(admin);
    const before = pushes(alice).length;

    const created = await sendCommand(admin, { type: "conversation.create", workspaceId: f.adminWorkspace.id });
    if (created.type !== "state") throw new Error("expected admin state");
    const conversationId = created.conversation.id;
    await prompt(f, admin, conversationId, "Private");
    await expect.poll(() => pushes(admin).some((push) => count(push, f.adminWorkspace.id) === 1 &&
      push.conversations.some((item) => item.id === conversationId))).toBe(true);
    await sleep(150);
    expect(pushes(alice)).toHaveLength(before);
    const serialized = JSON.stringify(alice.messages);
    for (const hidden of [f.adminWorkspace.id, conversationId, "Private"]) expect(serialized).not.toContain(hidden);
  });

  it("re-lists without a workspace after the member's access is removed", async () => {
    const f = await fixture();
    seed(f, f.memberWorkspace.id, "Member conversation");
    const { alice } = await connect(f);
    expect(workspaceIds(await subscribe(alice))).toEqual([f.memberWorkspace.id]);
    const mark = alice.messages.length;

    f.memberships.replace(f.memberWorkspace.id, []);
    await expect.poll(() => alice.messages.slice(mark).some((message) => message.type === "access.changed")).toBe(true);
    const changed = alice.messages.findIndex((message, index) => index >= mark && message.type === "access.changed");
    // The socket stays open and is re-listed under fresh admission.
    expect(alice.ws.readyState).toBe(WebSocket.OPEN);
    await expect.poll(() => alice.messages.slice(changed).filter(isRecent).some((message) => message.counts.length === 0)).toBe(true);
    await sleep(100);
    for (const message of alice.messages.slice(changed).filter(isRecent)) {
      expect(message.requestId).toBeUndefined();
      expect(message).toEqual({ type: "user.history.recent", conversations: [], counts: [] });
    }
    expect(JSON.stringify(alice.messages.slice(changed))).not.toContain(f.memberWorkspace.id);

    // Re-granting re-lists the workspace again.
    f.memberships.replace(f.memberWorkspace.id, ["member-alice"]);
    await expect.poll(() => pushes(alice).at(-1)?.counts).toEqual([{ workspaceId: f.memberWorkspace.id, conversations: 1 }]);
  });

  it("debounces bursts of changes into a few pushes per socket", async () => {
    const f = await fixture(300);
    const { alice, admin } = await connect(f);
    const created = await sendCommand(alice, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    if (created.type !== "user.state") throw new Error("expected member state");
    const conversationId = created.conversation.id;
    await prompt(f, alice, conversationId, "Persist me");
    await subscribe(alice);
    await subscribe(admin);
    await sleep(400);
    const before = { alice: pushes(alice).length, admin: pushes(admin).length };

    const renames = 8;
    for (let index = 1; index <= renames; index += 1) {
      admin.ws.send(JSON.stringify({ type: "conversation.rename", requestId: `burst-${index}`, conversationId, title: `Burst ${index}` }));
    }
    const final = (client: Client) => pushes(client).some((push) => push.conversations.some((item) => item.id === conversationId && item.title === `Burst ${renames}`));
    await expect.poll(() => final(alice), { timeout: 5_000 }).toBe(true);
    await expect.poll(() => final(admin), { timeout: 5_000 }).toBe(true);
    await sleep(400);
    for (let index = 1; index <= renames; index += 1) {
      expect(admin.messages.find((message) => "requestId" in message && message.requestId === `burst-${index}`)).toMatchObject({ type: "state" });
    }
    const aliceBurst = pushes(alice).length - before.alice;
    const adminBurst = pushes(admin).length - before.admin;
    expect(aliceBurst).toBeGreaterThanOrEqual(1);
    expect(aliceBurst).toBeLessThanOrEqual(3);
    expect(adminBurst).toBeGreaterThanOrEqual(1);
    expect(adminBurst).toBeLessThanOrEqual(3);
  });
});

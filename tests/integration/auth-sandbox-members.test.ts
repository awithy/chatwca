import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { SandboxWorkerClient } from "../../src/server/sandbox/worker-client.js";
import { AUTHOR_CUSTOM_TYPE } from "../../src/server/message-attribution.js";
import {
  authenticatedSandboxMembers, barrier, command, MEMBER_IDS, SAFE_PNG, SAFE_TEXT,
  type MemberSocket,
} from "../fixtures/auth-sandbox-members.js";
import { TEST_PASSWORD_HASH } from "../fixtures/auth.js";

type Fixture = Awaited<ReturnType<typeof authenticatedSandboxMembers>>;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  try { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }
  finally { vi.restoreAllMocks(); }
});
async function fixture(networkPolicy: "isolated" | "managed-egress") {
  const f = await authenticatedSandboxMembers(networkPolicy);
  cleanups.push(() => f.cleanup());
  return f;
}
async function member(f: Fixture, username = "alice") {
  const auth = await f.login(username);
  return { ...auth, client: await f.socket(auth.cookie) };
}
async function create(f: Fixture, client: MemberSocket) {
  const response = await command(client, { type: "conversation.create", workspaceId: f.aliceWorkspace.id });
  if (response.type !== "user.state") throw new Error(`Member create failed: ${JSON.stringify(response)}`);
  expect(response.conversation.securityProfile).toBe("workspace-sandboxed");
  return response.conversation.id;
}
async function idle(client: MemberSocket, conversationId: string) {
  await expect.poll(async () => {
    const response = await command(client, { type: "conversation.state", conversationId });
    return response.type === "user.state" ? response.conversation.status : response.type;
  }, { timeout: 15_000 }).toBe("idle");
}
function imagePath(id: string, target = "safe.png") {
  return `/api/conversations/${id}/workspace-images?path=${encodeURIComponent(target)}`;
}
function expectNoSensitiveBytes(bytes: Buffer) {
  const text = bytes.toString("utf8");
  expect(text).not.toContain(TEST_PASSWORD_HASH);
  expect(text).not.toContain("passwordHash");
  expect(bytes.includes(SAFE_PNG)).toBe(false);
}

// Opt in only on real supported hosts; an unavailable helper/probe FAILS rather
// than becoming fake readiness, a forbidden result, or an unrestricted fallback.
describe.skipIf(process.env.CHATWCA_SANDBOX_CAPABLE !== "1").each(["isolated", "managed-egress"] as const)("authenticated ordinary member / real %s startup", (networkPolicy) => {
  it("creates, prompts through an actual worker, aborts, reopens native authors, and denies disjoint/zero guessed work before IO", async () => {
    const f = await fixture(networkPolicy);
    const alice = await member(f);
    const bob = await member(f, "bob");
    const zero = await member(f, "zero");
    const id = await create(f, alice.client);
    const state = await command(alice.client, { type: "conversation.state", conversationId: id });
    expect(state).toMatchObject({ type: "user.state", conversation: { networkPolicy } });
    // Verify default startup supplied its real sandbox graph to the original factory.
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.create.mock.calls[0]?.[0]?.sandbox?.hiddenPaths).toContain(f.auth.usersFile);
    expect(f.create.mock.calls[0]?.[0]?.sandbox?.validatePaths).toBeTypeOf("function");
    expect(f.create.mock.calls[0]?.[0]?.sandbox?.managedNetwork !== undefined).toBe(networkPolicy === "managed-egress");
    const read = vi.spyOn(SandboxWorkerClient.prototype, "readFile");
    f.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: "safe.txt" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Worker read completed"),
    ]);
    expect(await command(alice.client, { type: "prompt.submit", conversationId: id, text: "Read the safe workspace file", images: [] })).toMatchObject({ type: "ack" });
    await idle(alice.client, id);
    expect(read.mock.calls.some(([input]) => input.path.endsWith("safe.txt"))).toBe(true);
    expect(f.entries()).toContainEqual(expect.objectContaining({ type: "message", message: expect.objectContaining({ role: "toolResult", toolName: "read", content: [{ type: "text", text: SAFE_TEXT }] }) }));
    expect(f.entries()).toContainEqual(expect.objectContaining({ type: "custom", customType: AUTHOR_CUSTOM_TYPE, data: expect.objectContaining({ author: { kind: "user", userId: "member-alice", username: "alice" } }) }));
    const calls = f.faux.state.callCount;
    const reads = read.mock.calls.length;
    const starts = vi.spyOn(SandboxWorkerClient, "start");
    const entriesBefore = f.entries();
    for (const foreign of [bob.client, zero.client]) {
      for (const input of [
        { type: "conversation.state", conversationId: id },
        { type: "prompt.submit", conversationId: id, text: "foreign-canary-never-handed-off", images: [] },
        { type: "conversation.open", workspaceId: f.bobWorkspace.id, conversationId: id },
      ] satisfies Array<Parameters<typeof command>[1]>) expect(await command(foreign, input)).toMatchObject({ type: "error", code: "conversation_not_found" });
    }
    expect(await command(zero.client, { type: "workspace.list" })).toMatchObject({ type: "user.workspaces", workspaces: [] });
    expect(read.mock.calls).toHaveLength(reads);
    expect(starts).not.toHaveBeenCalled();
    expect(f.faux.state.callCount).toBe(calls);
    expect(f.entries()).toEqual(entriesBefore);
    expect(JSON.stringify(bob.client.messages)).not.toContain("Worker read completed");
    expect(JSON.stringify(zero.client.messages)).not.toContain("Worker read completed");

    // Real long-running worker command, not a fake provider-abort outcome.
    const exec = vi.spyOn(SandboxWorkerClient.prototype, "exec");
    const longCommand = "printf 'actual-worker-started' > abort-started.txt; sleep 300";
    f.faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command: longCommand, timeout: 300 }), { stopReason: "toolUse" })]);
    expect(await command(alice.client, { type: "prompt.submit", conversationId: id, text: "Start an abortable command", images: [] })).toMatchObject({ type: "ack" });
    await expect.poll(() => exec.mock.calls.some(([input]) => input.command === longCommand)).toBe(true);
    await expect.poll(() => existsSync(path.join(f.alicePath, "abort-started.txt"))).toBe(true);
    expect(readFileSync(path.join(f.alicePath, "abort-started.txt"), "utf8")).toBe("actual-worker-started");
    expect(await command(alice.client, { type: "conversation.abort", conversationId: id })).toMatchObject({ type: "ack" });
    await idle(alice.client, id);
    expect(starts).toHaveBeenCalled(); // Actual replacement, not unrestricted recovery.
    f.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: "safe.txt" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Replacement worker completed"),
    ]);
    expect(await command(alice.client, { type: "prompt.submit", conversationId: id, text: "Read after abort", images: [] })).toMatchObject({ type: "ack" });
    await idle(alice.client, id);
    expect(await command(alice.client, { type: "conversation.close", conversationId: id })).toMatchObject({ type: "ack" });
    const reopened = await command(alice.client, { type: "conversation.open", workspaceId: f.aliceWorkspace.id, conversationId: id });
    if (reopened.type !== "user.state") throw new Error("Expected reopened member state");
    expect(reopened.conversation.networkPolicy).toBe(networkPolicy);
    const userMessages = reopened.conversation.messages.filter((message) => message.role === "user");
    expect(userMessages).toHaveLength(3);
    expect(userMessages.map((message) => message.author)).toEqual(Array.from({ length: 3 }, () => ({ kind: "user", userId: "member-alice", username: "alice" })));
    expect(JSON.stringify(reopened)).toContain("Replacement worker completed");
    expect(JSON.stringify(reopened)).not.toContain(TEST_PASSWORD_HASH);
  }, 60_000);

  it("serves actual workspace and native tool images, denies disjoint IDs before worker IO, and masks credential direct/parent/encoded/relocated aliases", async () => {
    const f = await fixture(networkPolicy);
    const alice = await member(f);
    const bob = await member(f, "bob");
    const zero = await member(f, "zero");
    const id = await create(f, alice.client);
    const read = vi.spyOn(SandboxWorkerClient.prototype, "readFile");
    const safe = await f.http(imagePath(id), alice.cookie);
    expect(safe.status).toBe(200);
    expect(safe.bytes).toEqual(SAFE_PNG);
    expect(safe.headers["content-type"]).toBe("image/png");
    expect(safe.headers["cache-control"]).toBe("private, no-store");
    expect(safe.headers["x-content-type-options"]).toBe("nosniff");
    expect(read).toHaveBeenCalled();
    const calls = read.mock.calls.length;
    const lookup = vi.spyOn(ConversationRegistry.prototype, "getWorkspaceImage");
    for (const denied of [bob, zero]) {
      for (const url of [imagePath(id), `${imagePath(id)}&workspaceId=${f.bobWorkspace.id}`]) {
        const response = await f.http(url, denied.cookie);
        expect(response.status).toBe(404);
        expect(response.bytes.toString()).toBe('{"error":{"code":"not_found"}}');
      }
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(read.mock.calls).toHaveLength(calls);
    const attempts = [
      f.auth.usersFile, path.dirname(f.auth.usersFile), "credential.png", "operator/accounts.json",
      `../../synthetic-operator/accounts.json`, "/mounts/reference/credential.png", "/mounts/reference/operator/accounts.json",
      path.join(f.reference, "credential.png"),
    ];
    for (const target of attempts) {
      const before = read.mock.calls.length;
      const response = await f.http(imagePath(id, target), alice.cookie);
      expect(response.status, target).toBe(404);
      expect(response.bytes.toString()).toBe('{"error":{"code":"not_found"}}');
      expectNoSensitiveBytes(response.bytes);
      // A JSON account file merely failing image MIME validation is NOT proof
      // of credential isolation. The original worker operation must fail too.
      expect(read.mock.calls).toHaveLength(before + 1);
      expect(read.mock.calls[before]?.[0].path).toBe(target);
      const operation = read.mock.results[before];
      if (operation?.type !== "return") throw new Error("Missing real worker operation");
      await expect(operation.value).rejects.toBeInstanceOf(Error);
    }
    // Encoded path aliases pass through actual native HTTP/Express decoding.
    const beforeEncoded = read.mock.calls.length;
    const encoded = await f.http(`/api/conversations/${id}/workspace-images?path=%63redential%2epng`, alice.cookie);
    expect(encoded.status).toBe(404); expectNoSensitiveBytes(encoded.bytes);
    expect(read.mock.calls[beforeEncoded]?.[0].path).toBe("credential.png");
    const encodedOperation = read.mock.results[beforeEncoded];
    if (encodedOperation?.type !== "return") throw new Error("Missing decoded worker operation");
    await expect(encodedOperation.value).rejects.toBeInstanceOf(Error);
    const relocatedSafe = await f.http(imagePath(id, "/mounts/reference/safe.png"), alice.cookie);
    expect(relocatedSafe.status).toBe(200); expect(relocatedSafe.bytes).toEqual(SAFE_PNG);
    expect(readFileSync(f.auth.usersFile, "utf8")).toContain(TEST_PASSWORD_HASH);

    // The actual read tool emits an image, Pi persists it natively, and HTTP
    // retrieves that same entry; no appendMessage fabricated image fixture.
    f.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: "safe.png" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Native image read complete"),
    ]);
    expect(await command(alice.client, { type: "prompt.submit", conversationId: id, text: "Read safe.png", images: [] })).toMatchObject({ type: "ack" });
    await idle(alice.client, id);
    const entry = f.entries().find((candidate) => candidate.type === "message" && candidate.message?.role === "toolResult" && JSON.stringify(candidate.message.content).includes('"type":"image"'));
    if (!entry?.id) throw new Error("Real worker image result was not persisted");
    const url = `/api/conversations/${id}/messages/${entry.id}/images/0`;
    const native = await f.http(url, alice.cookie);
    expect(native.status).toBe(200); expect(native.bytes).toEqual(SAFE_PNG);
    expect(native.headers["cache-control"]).toBe("private, no-store");
    const nativeLookup = vi.spyOn(ConversationRegistry.prototype, "getImage");
    const beforeDenied = read.mock.calls.length;
    for (const denied of [bob, zero]) {
      const response = await f.http(url, denied.cookie);
      expect(response.status).toBe(404); expectNoSensitiveBytes(response.bytes);
      expect(response.bytes.toString()).toBe('{"error":{"code":"not_found"}}');
    }
    expect(nativeLookup).not.toHaveBeenCalled();
    expect(read.mock.calls).toHaveLength(beforeDenied);
    expect(JSON.stringify(f.entries())).not.toContain(TEST_PASSWORD_HASH);
  }, 60_000);

  it("withholds bytes after completed real worker image IO on revoke/regrant and logout, while a current peer and fresh authorized reads remain usable", async () => {
    const f = await fixture(networkPolicy);
    const alice = await member(f);
    const peer = await member(f, "peer");
    const id = await create(f, alice.client);
    const read = vi.spyOn(SandboxWorkerClient.prototype, "readFile");
    const original = ConversationRegistry.prototype.getWorkspaceImage;
    const lookup = vi.spyOn(ConversationRegistry.prototype, "getWorkspaceImage");
    for (const action of ["revoke-regrant", "logout"] as const) {
      const entered = barrier(); const release = barrier();
      cleanups.push(() => release.resolve());
      let imageReadCompleted = false;
      lookup.mockImplementationOnce(async function (this: ConversationRegistry, ...args) {
        const image = await original.apply(this, args);
        expect(image?.data).toEqual(SAFE_PNG);
        imageReadCompleted = true;
        entered.resolve();
        await release.promise;
        return image;
      });
      let responseSettled = false;
      const pending = f.http(imagePath(id), alice.cookie).then((response) => { responseSettled = true; return response; });
      await entered.promise;
      expect(imageReadCompleted).toBe(true);
      expect(responseSettled).toBe(false);
      expect(read).toHaveBeenCalled();
      if (action === "revoke-regrant") {
        expect(await command(f.admin, { type: "workspace.members.replace", workspaceId: f.aliceWorkspace.id, userIds: ["member-peer"] })).toMatchObject({ type: "workspace.members" });
        expect(await command(f.admin, { type: "workspace.members.replace", workspaceId: f.aliceWorkspace.id, userIds: MEMBER_IDS })).toMatchObject({ type: "workspace.members" });
      } else {
        const logout = await f.http("/api/auth/logout", alice.cookie, "POST", undefined, { "X-CSRF-Token": alice.csrfToken });
        expect(logout.status).toBe(204);
      }
      // A different valid session is unaffected while the stale HTTP is paused.
      const validPeer = await f.http(imagePath(id), peer.cookie);
      expect(validPeer.status).toBe(200); expect(validPeer.bytes).toEqual(SAFE_PNG);
      release.resolve();
      const stale = await pending;
      expect(stale.status).toBe(action === "logout" ? 401 : 404);
      expectNoSensitiveBytes(stale.bytes);
      expect(stale.headers["content-type"]).not.toBe("image/png");
      const fresh = action === "logout" ? await f.login("alice") : alice;
      const safe = await f.http(imagePath(id), fresh.cookie);
      expect(safe.status).toBe(200); expect(safe.bytes).toEqual(SAFE_PNG);
      expect(await command(peer.client, { type: "conversation.state", conversationId: id })).toMatchObject({ type: "user.state", conversation: { id, status: "idle" } });
    }
  }, 60_000);
});

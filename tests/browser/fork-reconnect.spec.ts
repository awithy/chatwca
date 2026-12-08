import { expect, test, type Page } from "@playwright/test";

function conversationIdentities(page: Page): string[] {
  const identities: string[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string") return;
    const frame = JSON.parse(payload) as { type?: string; conversation?: { id?: string } };
    if (frame.type === "state" && frame.conversation?.id) identities.push(frame.conversation.id);
  }));
  return identities;
}

import {
  createConversation,
  deleteSelectedConversation,
  openConversationActions,
  submitAndWait,
  waitForConnected,
} from "./helpers.js";

test("fork selects a new conversation and prefills an editable unsent prompt", async ({ page }) => {
  const sourcePrompt = "Fork this editable prompt";
  const identities = conversationIdentities(page);
  await waitForConnected(page);
  await createConversation(page);
  await submitAndWait(page, sourcePrompt);

  const sourceRow = page.locator("button.recent-row").filter({
    has: page.getByText(sourcePrompt, { exact: true }),
  });
  const sourceMessages = await page.locator(".chat-message").count();
  const sourceEntry = await page.locator(".message-user").first().getAttribute("data-entry-id");
  expect(sourceEntry).toBeTruthy();
  const sourceId = identities.at(-1);
  expect(sourceId).toBeDefined();
  await page.getByRole("button", { name: "Fork conversation from this message" }).click();

  const composer = page.getByRole("textbox", { name: "Message" });
  // Native Pi forks before the first user entry; the old fake invented a title.
  await expect(page.getByRole("heading", { name: "Untitled conversation", exact: true })).toBeVisible();
  expect(identities.at(-1)).toBeDefined();
  expect(identities.at(-1)).not.toBe(sourceId);
  await expect(composer).toHaveValue(sourcePrompt);
  await expect(page.locator(".chat-message")).toHaveCount(0);
  await composer.fill(`${sourcePrompt} with browser edits`);
  await expect(composer).toHaveValue(`${sourcePrompt} with browser edits`);
  await expect(page.locator(".message-user")).toHaveCount(0);
  await expect(sourceRow).toBeVisible();

  await deleteSelectedConversation(page);
  await sourceRow.click();
  await expect(page.locator(".chat-message")).toHaveCount(sourceMessages);
  await expect(sourceRow).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".message-user").first()).toHaveAttribute("data-entry-id", sourceEntry!);
  await deleteSelectedConversation(page);
});

test("rewind replaces the source with a fork and prefills the selected prompt", async ({ page }) => {
  const sourcePrompt = "Rewind this editable prompt";
  const identities = conversationIdentities(page);
  await waitForConnected(page);
  await createConversation(page);
  await submitAndWait(page, sourcePrompt);

  const sourceRow = page.locator("button.recent-row").filter({
    has: page.getByText(sourcePrompt, { exact: true }),
  });
  await expect(sourceRow).toHaveCount(1);
  const sourceId = identities.at(-1);
  expect(sourceId).toBeDefined();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Rewind conversation to this message" }).click();

  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(page.getByRole("heading", { name: "Untitled conversation", exact: true })).toBeVisible();
  expect(identities.at(-1)).toBeDefined();
  expect(identities.at(-1)).not.toBe(sourceId);
  await expect(composer).toHaveValue(sourcePrompt);
  await expect(page.locator(".chat-message")).toHaveCount(0);
  await expect(sourceRow).toHaveCount(0);

  await deleteSelectedConversation(page);
});

test("managed badges and dismissible blocked notices survive reconnect and refresh", async ({ page }) => {
  const workspaceName = "Managed lifecycle workspace";
  const prompt = "Blocked network reconnect while streaming";
  await waitForConnected(page);
  await page.getByRole("button", { name: "Add workspace", exact: true }).click();
  const form = page.getByRole("form", { name: "Create workspace" });
  await form.getByLabel("Name").fill(workspaceName);
  await form.getByLabel("Directory path").fill("/tmp/chatwca-managed-lifecycle");
  await form.getByLabel("Security profile", { exact: true }).selectOption("workspace-sandboxed");
  await form.getByLabel("Sandbox network", { exact: true }).selectOption("managed-egress");
  page.once("dialog", (dialog) => dialog.accept());
  await form.getByRole("button", { name: "Add workspace" }).click();
  await expect(page.getByRole("heading", { name: `Start in ${workspaceName}` })).toBeVisible();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await submitAndWait(page, prompt);

  await expect(page.locator(".security-card")).toHaveAttribute("aria-label", "Conversation security: Sandboxed · Managed egress");
  const blocked = page.getByRole("region", { name: "Blocked network destinations" });
  await expect(blocked).toContainText("blocked.example.com");
  await expect(blocked).toContainText("port 443");
  await expect(blocked).toContainText("https-connect");
  // This destination is on the configured explicit deny list; the real proxy
  // reports its precise reason rather than the old fake's generic allowlist miss.
  await expect(blocked).toContainText("explicit_deny");
  await expect(blocked).toContainText("3 occurrences");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await blocked.getByRole("button", { name: "Dismiss blocked network notices" }).click();
  await expect(blocked).toHaveCount(0);

  const sourceRow = page.locator("button.recent-row").filter({
    hasText: prompt,
    hasNotText: `Fork of ${prompt}`,
  });
  await page.getByRole("button", { name: "Fork conversation from this message" }).click();
  await expect(page.getByRole("heading", { name: "Untitled conversation", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(prompt);
  await expect(page.locator(".security-card")).toHaveAttribute("aria-label", "Conversation security: Sandboxed · Managed egress");
  await openConversationActions(page);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await sourceRow.click();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Rewind conversation to this message" }).click();
  await expect(page.getByRole("heading", { name: "Untitled conversation", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(prompt);
  await expect(page.locator(".security-card")).toHaveAttribute("aria-label", "Conversation security: Sandboxed · Managed egress");
  await openConversationActions(page);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
});

test("recovers only the in-memory selected workspace and conversation after a socket interruption", async ({ page }) => {
  const sent: Array<{
    socket: number;
    type?: string;
    workspaceId?: string;
    conversationId?: string;
  }> = [];
  let socketSequence = 0;
  page.on("websocket", (socket) => {
    socketSequence += 1;
    const socketId = socketSequence;
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      sent.push({ socket: socketId, ...(JSON.parse(payload) as object) });
    });
  });

  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    class CountingWebSocket extends NativeWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const counters = window as typeof window & {
          __chatwcaSocketOpens?: number;
          __chatwcaSocketCloses?: number;
        };
        counters.__chatwcaSocketOpens = (counters.__chatwcaSocketOpens ?? 0) + 1;
        this.addEventListener("close", () => {
          counters.__chatwcaSocketCloses = (counters.__chatwcaSocketCloses ?? 0) + 1;
        });
      }
    }
    window.WebSocket = CountingWebSocket;
  });

  const prompt = "Reconnect while streaming";
  const identities = conversationIdentities(page);
  await waitForConnected(page);
  await createConversation(page);
  const sourceId = identities.at(-1);
  expect(sourceId).toBeDefined();
  await page.getByRole("textbox", { name: "Message" }).fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".title-status")).toContainText("Running");

  await expect.poll(() => page.evaluate(() => (
    window as typeof window & { __chatwcaSocketCloses?: number }
  ).__chatwcaSocketCloses ?? 0)).toBeGreaterThanOrEqual(1);
  await expect.poll(() => page.evaluate(() => (
    window as typeof window & { __chatwcaSocketOpens?: number }
  ).__chatwcaSocketOpens ?? 0)).toBeGreaterThanOrEqual(2);
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.locator(".message-assistant").last()).toContainText(
    `Deterministic response to: ${prompt}`,
    { timeout: 4_000 },
  );
  await expect(page.locator(".title-status")).toContainText("Idle");
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("");

  const initiallySelectedWorkspace = sent.find(
    ({ socket, type }) => socket === 1 && type === "history.list",
  )?.workspaceId;
  const reconnectSocket = Math.max(...sent.map(({ socket }) => socket));
  const reconnectCommands = sent.filter(({ socket }) => socket === reconnectSocket);
  expect(reconnectCommands[0]?.type).toBe("workspace.list");
  expect(reconnectCommands.filter(({ type }) => type === "history.list")).toEqual([
    expect.objectContaining({ workspaceId: initiallySelectedWorkspace }),
  ]);
  expect(reconnectCommands.filter(({ type }) => type === "conversation.state")).toEqual([
    expect.objectContaining({ conversationId: sourceId }),
  ]);

  await deleteSelectedConversation(page);
});

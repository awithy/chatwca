import { expect, test, type Page, type WebSocket as PlaywrightWebSocket } from "@playwright/test";

import { openConversationActions, submitAndWait, waitForConnected, workspaceRow } from "./helpers.js";
import { removeSyntheticWorkspaceDirectory } from "./legacy-storage.js";

interface WireMessage {
  readonly type?: string;
  readonly workspaceId?: string;
  readonly workspaces?: readonly { readonly id: string; readonly name: string }[];
}

function captureFrames(page: Page): {
  readonly sent: WireMessage[];
  readonly received: WireMessage[];
} {
  const sent: WireMessage[] = [];
  const received: WireMessage[] = [];
  page.on("websocket", (socket: PlaywrightWebSocket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload === "string") sent.push(JSON.parse(payload) as WireMessage);
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload === "string") received.push(JSON.parse(payload) as WireMessage);
    });
  });
  return { sent, received };
}

async function addWorkspace(
  page: Page,
  name: string,
  directoryPath: string,
  storeSessionsInWorkspace = false,
): Promise<void> {
  await page.getByRole("button", { name: "Add workspace", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add workspace" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Directory path").fill(directoryPath);
  if (storeSessionsInWorkspace) {
    await dialog.getByLabel("Store sessions in this workspace").check();
  }
  await dialog.getByRole("button", { name: "Add workspace", exact: true }).click();
  await expect(workspaceRow(page, name)).toBeVisible();
}

async function createSelectedConversation(
  page: Page,
  workspaceName: string,
  workspacePath: string,
): Promise<void> {
  // "New conversation" lives in the workspace picker's top bar; leave an open conversation first.
  const back = page.getByRole("button", { name: `Back to ${workspaceName}`, exact: true });
  if (await back.isVisible()) await back.click();
  await expect(page.getByRole("heading", { name: `Start in ${workspaceName}` })).toBeVisible();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeEnabled();
  await expect(page.locator(".conversation-subtitle")).toContainText(workspacePath);
}

test("does not request Pi history before a workspace is selected", async ({ page }) => {
  const frames = captureFrames(page);
  await page.goto("/");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(workspaceRow(page, "Browser workspace")).toBeVisible();

  await expect.poll(() => frames.sent.map(({ type }) => type)).toContain("workspace.list");
  expect(frames.sent.some(({ type }) => type === "history.list")).toBe(false);
  await expect(page.getByRole("heading", { name: "Select a workspace" })).toBeVisible();

  await workspaceRow(page, "Browser workspace").click();
  await expect.poll(() => frames.sent.filter(({ type }) => type === "history.list")).toHaveLength(1);
});

test("workspace actions menu escapes the workspace panel clipping layer", async ({ page }) => {
  await waitForConnected(page);
  await page.getByRole("button", { name: "Workspace actions for Browser workspace" }).click();

  const menu = page.getByRole("group", { name: "Actions for Browser workspace" });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("position", "fixed");
  expect(await menu.evaluate((element) => element.parentElement === document.body)).toBe(true);

  // `.sidebar-scroll` clips its overflow; the portalled menu must live outside it and above the sidebar.
  const scroller = page.locator(".app-sidebar .sidebar-scroll");
  expect(await scroller.evaluate((element) => getComputedStyle(element).overflowY)).toBe("auto");
  expect(await menu.evaluate((element) => element.closest(".sidebar-scroll") === null)).toBe(true);
  const menuZIndex = Number(await menu.evaluate((element) => getComputedStyle(element).zIndex));
  const sidebarZIndex = Number(await page.locator(".app-sidebar").evaluate(
    (element) => getComputedStyle(element).zIndex,
  ));
  expect(menuZIndex).toBeGreaterThan(sidebarZIndex);
});

test("orders workspaces by most recently selected", async ({ page }) => {
  await waitForConnected(page);
  await addWorkspace(page, "Recent workspace A", "/tmp/chatwca-recent-a");
  await addWorkspace(page, "Recent workspace B", "/tmp/chatwca-recent-b");

  const items = page.locator(".workspace-item");
  await expect(items.first()).toContainText("Recent workspace B");

  await page.getByRole("button", { name: /Recent workspace A.*chatwca-recent-a/ }).click();
  await expect(items.first()).toContainText("Recent workspace A");
  await expect(items.nth(1)).toContainText("Recent workspace B");
});

test("shows workspace conversations in the main view without opening one", async ({ page }) => {
  const olderPrompt = "Older workspace conversation";
  const latestPrompt = "Most recent workspace conversation";

  await waitForConnected(page);
  await addWorkspace(page, "Recent conversations", "/tmp/chatwca-recent-conversations");
  await createSelectedConversation(
    page,
    "Recent conversations",
    "/tmp/chatwca-recent-conversations",
  );
  await submitAndWait(page, olderPrompt);
  await createSelectedConversation(
    page,
    "Recent conversations",
    "/tmp/chatwca-recent-conversations",
  );
  await submitAndWait(page, latestPrompt);

  await addWorkspace(page, "Workspace switch target", "/tmp/chatwca-switch-target");
  await expect(page.getByRole("heading", { name: "Start in Workspace switch target" })).toBeVisible();

  await workspaceRow(page, "Recent conversations").click();

  await expect(page.getByRole("heading", { name: "Start in Recent conversations" })).toBeVisible();
  await expect(page.locator(".message-user")).toHaveCount(0);
  const pickerRows = page.locator(".workspace-picker-row");
  await expect(pickerRows).toHaveCount(2);
  await expect(pickerRows.first()).toContainText(latestPrompt);
  await expect(pickerRows.nth(1)).toContainText(olderPrompt);

  await pickerRows.first().click();
  await expect(page.locator(".message-user")).toContainText(latestPrompt);
  await expect(page.locator(".message-user")).not.toContainText(olderPrompt);
});

test("creates immutable workspace-local storage and shows it in workspace info", async ({ page }) => {
  const name = "Local session project";
  const directoryPath = "/tmp/chatwca-local-session-project";
  await waitForConnected(page);
  await addWorkspace(page, name, directoryPath, true);

  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  await page.getByRole("button", { name: `Workspace info ${name}` }).click();
  const info = page.getByRole("region", { name: `Workspace info for ${name}` });
  await expect(info).toContainText("Stored in workspace");
  await expect(info).toContainText(`${directoryPath}/.chatwca/sessions`);
  await info.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  await page.getByRole("button", { name: `Edit workspace ${name}` }).click();
  await expect(page.getByLabel("Store sessions in this workspace")).toHaveCount(0);
});

test("enables and disables parent-owned HTTP tools per workspace", async ({ page }) => {
  const name = "HTTP tool workspace";
  await waitForConnected(page);
  await page.getByRole("button", { name: "Add workspace", exact: true }).click();
  const addDialog = page.getByRole("dialog", { name: "Add workspace" });
  await addDialog.getByLabel("Name").fill(name);
  await addDialog.getByLabel("Directory path").fill("/tmp/chatwca-http-tool-workspace");
  const tool = page.getByRole("checkbox", { name: /Network Brain Search/ });
  await expect(tool).not.toBeChecked();
  await expect(page.getByText("POST http://127.0.0.1:53147/v1/search")).toBeVisible();
  await tool.check();
  await addDialog.getByRole("button", { name: "Add workspace", exact: true }).click();

  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  await page.getByRole("button", { name: `Workspace info ${name}` }).click();
  const info = page.getByRole("region", { name: `Workspace info for ${name}` });
  await expect(info).toContainText("Stored HTTP tools");
  await expect(info).toContainText("Effective HTTP tools");
  await expect(info).toContainText("network_brain_search");
  await info.getByRole("button", { name: "Close" }).click();

  await expect(page.getByRole("heading", { name: `Start in ${name}` })).toBeVisible();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  const security = page.locator(".security-card");
  await expect(security.locator(".prop-http-tools")).toHaveText("network_brain_search");
  await expect(security).toContainText("HTTP tools run outside sandbox networking");
  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  await page.getByRole("button", { name: `Edit workspace ${name}` }).click();
  await expect(tool).toBeChecked();
  await expect(tool).toBeDisabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await openConversationActions(page);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Close session", exact: true }).click();

  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  await page.getByRole("button", { name: `Edit workspace ${name}` }).click();
  await tool.uncheck();
  await page.getByRole("button", { name: "Save changes" }).click();

  // The action menu remains open so focus can return to the exact Edit trigger.
  await page.getByRole("button", { name: `Workspace info ${name}` }).click();
  const updatedInfo = page.getByRole("region", { name: `Workspace info for ${name}` });
  await expect(updatedInfo).toContainText("Stored HTTP toolsNone");
  await expect(updatedInfo).toContainText("Effective HTTP toolsNone");
  await expect(updatedInfo).toContainText("Unavailable HTTP tool selectionsNone");
});

test("marks an unavailable workspace and disables path-dependent actions", async ({ page }) => {
  await waitForConnected(page);
  await addWorkspace(
    page,
    "Unavailable project",
    "/tmp/chatwca-browser-unavailable-project",
  );
  removeSyntheticWorkspaceDirectory("/tmp/chatwca-browser-unavailable-project");
  await waitForConnected(page);
  await workspaceRow(page, "Unavailable project").click();

  const workspace = page.getByRole("button", { name: /Unavailable project.*Unavailable/ });
  await expect(workspace).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace unavailable" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeDisabled();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Workspace actions for Unavailable project" }).click();
  await page.getByRole("button", { name: "Remove workspace Unavailable project" }).click();
  await expect(workspace).toHaveCount(0);
});

test("isolates workspace histories while a run continues in the background", async ({ page }) => {
  const backgroundPrompt = "Background stream slowly in isolated workspace A";
  const foregroundPrompt = "Workspace B owns this conversation";

  await waitForConnected(page);
  await addWorkspace(page, "Isolated A", "/tmp/chatwca-isolated-a");
  await createSelectedConversation(page, "Isolated A", "/tmp/chatwca-isolated-a");
  await page.getByRole("textbox", { name: "Message" }).fill(backgroundPrompt);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".title-status")).toContainText("Running");

  await addWorkspace(page, "Isolated B", "/tmp/chatwca-isolated-b");
  await expect(page.getByRole("heading", { name: "Start in Isolated B" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No conversations yet" })).toBeVisible();
  await expect(page.locator(".workspace-picker-row").filter({ hasText: backgroundPrompt })).toHaveCount(0);
  await createSelectedConversation(page, "Isolated B", "/tmp/chatwca-isolated-b");
  await submitAndWait(page, foregroundPrompt);

  await workspaceRow(page, "Isolated A").click();
  await expect(page.locator(".workspace-picker-row").filter({ hasText: foregroundPrompt })).toHaveCount(0);
  const backgroundPickerRow = page.locator(".workspace-picker-row").filter({ hasText: backgroundPrompt });
  await expect(backgroundPickerRow).toContainText("Idle", { timeout: 4_000 });
  await backgroundPickerRow.click();
  await expect(page.locator(".message-assistant").last()).toContainText(
    `Deterministic response to: ${backgroundPrompt}`,
  );
});

test("rejects out-of-order history after rapid workspace switching", async ({ page }) => {
  const frames = captureFrames(page);
  let delayedWorkspaceId: string | undefined;
  let releaseHistory: (() => void) | undefined;
  const deliveredHistoryIds: (string | undefined)[] = [];
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      const frame = JSON.parse(String(message)) as WireMessage;
      const deliver = () => {
        if (frame.type === "history") deliveredHistoryIds.push(frame.workspaceId);
        socket.send(message);
      };
      if (frame.type === "history" && frame.workspaceId === delayedWorkspaceId) {
        releaseHistory = deliver;
      } else {
        deliver();
      }
    });
  });
  const sourcePrompt = "Out-of-order source conversation";

  await waitForConnected(page);
  await addWorkspace(page, "History source", "/tmp/chatwca-out-of-order-source");
  await createSelectedConversation(page, "History source", "/tmp/chatwca-out-of-order-source");
  await submitAndWait(page, sourcePrompt);
  await addWorkspace(page, "History target", "/tmp/chatwca-out-of-order-target");
  await expect(page.getByRole("heading", { name: "Start in History target" })).toBeVisible();

  const latestWorkspaces = [...frames.received].reverse().find(
    (message) => message.type === "workspaces" && message.workspaces !== undefined,
  )?.workspaces;
  const sourceId = latestWorkspaces?.find(({ name }) => name === "History source")?.id;
  const targetId = latestWorkspaces?.find(({ name }) => name === "History target")?.id;
  expect(sourceId).toBeDefined();
  expect(targetId).toBeDefined();

  frames.received.splice(0);
  deliveredHistoryIds.splice(0);
  delayedWorkspaceId = sourceId;
  await workspaceRow(page, "History source").click();
  await expect.poll(() => releaseHistory !== undefined).toBe(true);
  await workspaceRow(page, "History target").click();
  await expect.poll(() => deliveredHistoryIds).toContain(targetId);
  releaseHistory!();

  await expect.poll(() => deliveredHistoryIds).toEqual([targetId, sourceId]);

  await expect(page.getByRole("heading", { name: "Start in History target" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No conversations yet" })).toBeVisible();
  await expect(page.locator(".workspace-picker-row").filter({ hasText: sourcePrompt })).toHaveCount(0);
});

test("busy workspace mutation is rejected and removal retains closed sessions", async ({ page }) => {
  const workspaceName = "Retained project";
  const workspacePath = "/tmp/chatwca-retained-project";
  const prompt = "Session retained after workspace removal";

  await waitForConnected(page);
  await addWorkspace(page, workspaceName, workspacePath);
  await createSelectedConversation(page, workspaceName, workspacePath);
  await submitAndWait(page, prompt);

  await page.getByRole("button", { name: `Workspace actions for ${workspaceName}` }).click();
  await page.getByRole("button", { name: `Edit workspace ${workspaceName}` }).click();
  await expect(page.getByLabel("Name")).toBeEnabled();
  await expect(page.getByLabel("Directory path")).toBeDisabled();
  await expect(page.getByLabel("Security profile", { exact: true })).toBeDisabled();
  await expect(page.getByText("Close this workspace’s live conversations before changing its directory", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();

  page.once("dialog", (dialog) => dialog.accept());
  // Cancel restores focus to the still-open Edit action menu.
  await page.getByRole("button", { name: `Remove workspace ${workspaceName}` }).click();
  await expect(page.getByRole("alert")).toContainText("Close the workspace's live conversations");

  await openConversationActions(page);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Close session", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: `Workspace actions for ${workspaceName}` }).click();
  await page.getByRole("button", { name: `Remove workspace ${workspaceName}` }).click();
  await expect(workspaceRow(page, workspaceName)).toHaveCount(0);

  await addWorkspace(page, workspaceName, workspacePath);
  const retained = page.locator(".workspace-picker-row").filter({ hasText: prompt });
  await expect(retained).toContainText("Closed");
  await expect(page.locator(".message-user")).toHaveCount(0);
  await retained.click();
  await expect(page.locator(".title-status")).toContainText("Idle");
  await expect(page.locator(".message-user")).toContainText(prompt);
});

import type { Page } from "@playwright/test";
import { expect, test } from "./auth-fixtures.js";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openSidebarIfCollapsed, workspaceRow } from "./helpers.js";

/** Both roles show `name · role` in the shared sidebar footer. */
function signedInAs(page: Page, username: string) {
  const role = username === "admin" ? "admin" : "user";
  return page.locator(".sidebar-footer .sidebar-account").filter({ hasText: new RegExp(`^${username} · ${role}$`) });
}

/** A user's workspace-picker row for a conversation title in the given status ("Idle", "Closed", "Running"). */
function pickerRow(page: Page, title: string, status: string) {
  return page.locator("button.workspace-picker-row").filter({ hasText: title }).filter({ hasText: status });
}

/** The fixture's workspaces and data dir live under the temp root that contains `workspaceRoot`. */
async function expectNoHostPath(page: Page, workspaceRoot: string): Promise<void> {
  const tempRoot = path.dirname(workspaceRoot);
  expect(tempRoot).toContain("chatwca-browser-auth-");
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  expect(html).not.toContain(workspaceRoot);
  expect(html).not.toContain(tempRoot);
}

async function login(page: Page, username: string): Promise<void> {
  await page.getByRole("textbox", { name: "Username", exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(signedInAs(page, username)).toBeVisible();
}

/** Users are auto-selected into their first usable workspace; clicking the row again shows its picker. */
async function selectShared(page: Page): Promise<void> {
  await openSidebarIfCollapsed(page);
  await workspaceRow(page, "Shared sandbox workspace").click();
  await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeEnabled();
}
async function openMembers(page: Page, workspaceName = "Shared sandbox workspace"): Promise<void> {
  if (!await page.getByRole("region", { name: `Workspace info for ${workspaceName}`, exact: true }).isVisible()) {
    await page.getByRole("button", { name: `Workspace actions for ${workspaceName}`, exact: true }).click();
    await page.getByRole("button", { name: `Workspace info ${workspaceName}`, exact: true }).click();
  }
  const editor = page.locator(".membership-editor");
  if (await editor.getAttribute("open") === null) await page.getByText("Workspace members", { exact: true }).click();
  await expect(editor.locator("fieldset")).toBeVisible();
}
async function submit(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".message-assistant").last()).toContainText("Offline shared response.");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
}

test("public session check precedes private HTTP/WS; generic credential errors and no web-storage secrets", async ({ page }) => {
  const requests: string[] = []; const sockets: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  page.on("websocket", (socket) => sockets.push(socket.url()));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
  expect(requests).toContain("/api/auth/session"); expect(requests).not.toContain("/api/config"); expect(sockets).toEqual([]);
  for (const username of ["unknown", "alice"]) {
    await page.getByRole("textbox", { name: "Username", exact: true }).fill(username);
    await page.getByLabel("Password", { exact: true }).fill("wrong-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("Invalid username or password.");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  }
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Too many login attempts. Try again in");
  // A distinct valid account is a positive control without sleeping through backoff.
  await login(page, "empty");
  await expect(page.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
  expect(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))).toEqual({ local: {}, session: {} });
  expect(new URL(page.url()).search).toBe("");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
});

test("admin sees membership constraints; same-tab account switch evicts private role views and makes no admin requests", async ({ page }) => {
  await page.goto("/"); await login(page, "admin");
  await workspaceRow(page, "Private administrative workspace").click();
  await openMembers(page, "Private administrative workspace");
  await expect(page.getByText(/Unrestricted workspaces cannot have user members/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "alice" })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "bob" })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "admin" })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove all members" }).click();
  await expect(page.getByText("Workspace members saved.")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  const requests: string[] = []; const commands: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => commands.push(String(payload))));
  await login(page, "empty");
  await expect(page.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
  await expect(page.getByText("Private administrative workspace", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Jobs", exact: true })).toHaveCount(0);
  await expect(page.getByText("Workspace members", { exact: true })).toHaveCount(0);
  expect(requests).not.toContain("/api/admin/accounts"); expect(commands.some((command) => command.includes("job.list"))).toBe(false);
});

test("admin workspace creation keeps authoritative success and selects the new workspace across invalidation", async ({ page, authenticatedServer }) => {
  const directory = path.join(authenticatedServer.workspaceRoot, "created-by-admin"); mkdirSync(directory);
  await page.goto("/"); await login(page, "admin");
  await page.getByRole("button", { name: "Add workspace", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add workspace" });
  await dialog.getByLabel("Name", { exact: true }).fill("Created administrative workspace");
  await dialog.getByLabel("Directory path", { exact: true }).fill(directory);
  await dialog.getByLabel("Store sessions in this workspace").check();
  await dialog.getByRole("button", { name: "Add workspace", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Start in Created administrative workspace", exact: true })).toBeVisible();
});

test("admin membership controls preserve the compact keyboard-accessible top bar and title block", async ({ page }) => {
  await page.goto("/"); await login(page, "admin");
  await workspaceRow(page, "Private administrative workspace").click();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  const topBar = page.locator(".top-bar");
  const workspaceRows = await page.locator(".app-sidebar .workspace-select-button").all();
  expect(workspaceRows.length).toBeGreaterThan(0);
  for (const row of workspaceRows) expect((await row.boundingBox())?.height).toBeLessThanOrEqual(29);
  for (const width of [1280, 900, 800]) {
    await page.setViewportSize({ width, height: 720 });
    expect((await topBar.boundingBox())?.height).toBeLessThanOrEqual(46);
    await expect(topBar.getByRole("button", { name: "Close session", exact: true })).toBeInViewport();
    await expect(topBar.getByRole("button", { name: "Toggle conversation details" })).toBeInViewport();
  }
  const edit = page.getByRole("button", { name: "Edit conversation title" });
  await edit.focus(); await page.keyboard.press("Enter");
  await expect(page.getByLabel("Conversation title", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(edit).toBeFocused();
});

test("mobile account controls retain chat height and do not obscure the timeline", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/"); await login(page, "admin");
  const openDrawer = page.getByRole("button", { name: "Open workspaces and conversations", exact: true });
  await openDrawer.click();
  await workspaceRow(page, "Private administrative workspace").click();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeEnabled();
  // The 46px top bar is the only chrome above the conversation; account controls live in the drawer.
  expect((await page.locator(".top-bar").boundingBox())?.height).toBeLessThanOrEqual(46);
  expect((await page.locator(".conversation-content").boundingBox())?.height).toBeGreaterThan(750);
  expect((await page.locator(".message-timeline").boundingBox())?.height).toBeGreaterThan(600);
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await expect(signOut).not.toBeInViewport();
  await openDrawer.click();
  await expect(signOut).toBeInViewport();
  await expect(signedInAs(page, "admin")).toBeInViewport();
});

test("mobile assigned-user chat keeps composer and shared author timeline inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/"); await login(page, "alice"); await selectShared(page);
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeInViewport();
  const composer = await page.locator(".composer").boundingBox();
  expect((composer?.y ?? 0) + (composer?.height ?? 0)).toBeLessThanOrEqual(844);
  await submit(page, "Mobile shared text");
  await expect(page.locator(".message-user .message-heading strong")).toHaveText(["alice"]);
  expect((await page.locator(".message-timeline").boundingBox())?.height).toBeGreaterThan(120);
});

test("cookie-sharing tabs evict private state when another tab signs out", async ({ page, context }) => {
  await page.goto("/"); await login(page, "admin");
  const other = await context.newPage(); await other.goto("/");
  await expect(signedInAs(other, "admin")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(other.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
  await expect(other.getByRole("button", { name: /Private administrative workspace/ })).toHaveCount(0);
});

test("real sandbox users share exact persisted authors through reopen, fork and rewind drafts", async ({ browser }) => {
  const aliceContext = await browser.newContext(); const bobContext = await browser.newContext();
  try {
    const alice = await aliceContext.newPage(); const bob = await bobContext.newPage();
    await alice.goto("/"); await login(alice, "alice"); await selectShared(alice);
    await alice.getByRole("button", { name: "New conversation", exact: true }).click();
    await expect(alice.getByRole("textbox", { name: "Message", exact: true })).toBeEnabled();
    await submit(alice, "Identical shared text");
    await expect(alice.locator(".message-user .message-heading strong")).toHaveText(["alice"]);
    await bob.goto("/"); await login(bob, "bob"); await selectShared(bob);
    await pickerRow(bob, "Identical shared text", "Idle").first().click();
    await submit(bob, "Identical shared text");
    await expect(alice.locator(".message-user .message-heading strong")).toHaveText(["alice", "bob"]);
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice", "bob"]);
    await bob.reload(); await selectShared(bob);
    await pickerRow(bob, "Identical shared text", "Idle").first().click();
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice", "bob"]);
    await bob.locator(".message-user .message-fork-button").last().click();
    await expect(bob.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Identical shared text");
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice"]);
    await submit(bob, "Identical shared text");
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice", "bob"]);
    bob.once("dialog", async (dialog) => { expect(dialog.message()).toContain("all members"); await dialog.accept(); });
    await bob.locator(".message-user .message-rewind-button").last().click();
    await expect(bob.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Identical shared text");
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice"]);
    await submit(bob, "Identical shared text");
    // Bob rewinds Alice's inherited entry. It is a plain draft, not Alice's new message.
    bob.once("dialog", async (dialog) => { expect(dialog.message()).toContain("all members"); await dialog.accept(); });
    await bob.locator(".message-user .message-rewind-button").first().click();
    await expect(bob.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Identical shared text");
    await expect(bob.locator(".message-user")).toHaveCount(0);
    await submit(bob, "Identical shared text");
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["bob"]);
    bob.once("dialog", async (dialog) => { expect(dialog.message()).toContain("all members"); await dialog.accept(); });
    await bob.getByRole("button", { name: "Close session", exact: true }).click();
    // Closing returns to the picker; the server pushes the updated history.
    await pickerRow(bob, "Identical shared text", "Closed").first().click();
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["bob"]);
  } finally { await aliceContext.close(); await bobContext.close(); }
});

test("user conversation and workspace info never expose host paths or tool names", async ({ page, authenticatedServer }) => {
  await page.goto("/"); await login(page, "alice"); await selectShared(page);
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await submit(page, "Privacy check");
  const security = page.locator(".security-card");
  if (!await security.isVisible()) await page.getByRole("button", { name: "Toggle conversation details" }).click();
  await expect(security).toBeVisible();
  await expect(security.locator(".prop-http-tools")).toHaveText(/^(Enabled|Disabled)$/);
  await expect(security.locator(".prop-history-tools")).toHaveText(/^(Enabled|Disabled)$/);
  await expect(security.locator(".prop-http-tools .pill, .prop-history-tools .pill")).toHaveCount(0);
  await expectNoHostPath(page, authenticatedServer.workspaceRoot);
  await page.getByRole("button", { name: "Workspace info Shared sandbox workspace", exact: true }).click();
  await expect(page.getByRole("region", { name: "Workspace info for Shared sandbox workspace", exact: true })).toBeVisible();
  await expectNoHostPath(page, authenticatedServer.workspaceRoot);
});

test("a same-workspace member deletes another author's shared conversation for everyone", async ({ browser }) => {
  const aliceContext = await browser.newContext(); const bobContext = await browser.newContext();
  try {
    const alice = await aliceContext.newPage(); const bob = await bobContext.newPage();
    await alice.goto("/"); await login(alice, "alice"); await selectShared(alice);
    await alice.getByRole("button", { name: "New conversation", exact: true }).click(); await submit(alice, "Delete Alice shared conversation");
    await bob.goto("/"); await login(bob, "bob"); await selectShared(bob);
    await pickerRow(bob, "Delete Alice shared conversation", "Idle").click();
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice"]);
    bob.once("dialog", async (dialog) => { expect(dialog.message()).toContain("all members"); await dialog.accept(); });
    await bob.locator(".top-bar").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(bob.locator("button.workspace-picker-row").filter({ hasText: "Delete Alice shared conversation" })).toHaveCount(0);
    await expect(alice.locator(".message-user")).toHaveCount(0);
    await expect(bob.getByRole("alert")).toHaveCount(0);
  } finally { await aliceContext.close(); await bobContext.close(); }
});

test("admin atomically grants a configured account; active user gets read-only assigned views without restart", async ({ browser }) => {
  const adminContext = await browser.newContext(); const userContext = await browser.newContext();
  try {
    const admin = await adminContext.newPage(); const user = await userContext.newPage();
    await user.goto("/"); await login(user, "empty");
    await expect(user.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
    await admin.goto("/"); await login(admin, "admin");
    await workspaceRow(admin, "Shared sandbox workspace").click();
    await openMembers(admin);
    await admin.getByRole("checkbox", { name: "empty", exact: true }).check();
    await admin.getByRole("button", { name: "Save members", exact: true }).click();
    await expect(user.getByRole("button", { name: "Shared sandbox workspace", exact: true })).toBeVisible();
    await selectShared(user); await user.getByRole("button", { name: "Workspace info Shared sandbox workspace", exact: true }).click();
    await expect(user.getByText("Read-only workspace information. Changes are managed by an administrator.")).toBeVisible();
    await expect(user.getByText("Conversation content may be sent to the configured model provider.")).toBeVisible();
    await expect(user.getByRole("checkbox")).toHaveCount(0);
    await expect(user.getByRole("button", { name: /Jobs|Add|Save members|Edit workspace/ })).toHaveCount(0);
    await workspaceRow(admin, "Shared sandbox workspace").click();
    await openMembers(admin);
    await admin.getByRole("checkbox", { name: "empty", exact: true }).uncheck();
    await admin.getByRole("button", { name: "Save members", exact: true }).click();
    await expect(user.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
  } finally { await adminContext.close(); await userContext.close(); }
});

test("invalid atomic membership replacement refetches authoritative members instead of showing optimistic success", async ({ page }) => {
  await page.goto("/"); await login(page, "admin");
  await workspaceRow(page, "Shared sandbox workspace").click();
  await openMembers(page);
  await expect(page.getByRole("checkbox", { name: "alice", exact: true })).toBeChecked();
  await page.evaluate(() => {
    const target = window as Window & { membershipReplaceCount?: number }; target.membershipReplaceCount = 0;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string") {
        const command = JSON.parse(data) as { type?: string; userIds?: string[] };
        if (command.type === "workspace.members.replace") {
          target.membershipReplaceCount = (target.membershipReplaceCount ?? 0) + 1;
          command.userIds = [...command.userIds ?? [], "unconfigured-account"];
          data = JSON.stringify(command);
        }
      }
      send.call(this, data);
    };
  });
  await page.getByRole("checkbox", { name: "empty", exact: true }).check();
  await page.getByRole("button", { name: "Save members", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "empty", exact: true })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "alice", exact: true })).toBeChecked();
  await expect(page.getByText("Workspace members saved.")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { membershipReplaceCount?: number }).membershipReplaceCount)).toBe(1);
});

test("revocation during admitted real-Pi provider IO evicts Alice and still delivers her frozen author to Bob", async ({ browser }) => {
  const controls = process.env.CHATWCA_AUTH_BROWSER_CONTROL_DIR;
  if (!controls) throw new Error("Real fixture control directory missing");
  for (const name of ["preparation-entered", "preparation-release"]) rmSync(path.join(controls, name), { force: true });
  const aliceContext = await browser.newContext(); const bobContext = await browser.newContext(); const adminContext = await browser.newContext();
  try {
    const alice = await aliceContext.newPage(); const bob = await bobContext.newPage(); const admin = await adminContext.newPage();
    await alice.goto("/"); await login(alice, "alice"); await selectShared(alice);
    await alice.getByRole("button", { name: "New conversation", exact: true }).click(); await submit(alice, "Before revoke");
    await bob.goto("/"); await login(bob, "bob"); await selectShared(bob);
    await pickerRow(bob, "Before revoke", "Idle").click();
    await alice.getByRole("textbox", { name: "Message", exact: true }).fill("Hold provider before revoke");
    await alice.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => existsSync(path.join(controls, "preparation-entered"))).toBe(true);
    await alice.getByRole("textbox", { name: "Message", exact: true }).fill("Queued identical");
    await alice.getByRole("radio", { name: "Follow up", exact: true }).click();
    await alice.getByRole("button", { name: "Follow up", exact: true }).click();
    await bob.getByRole("textbox", { name: "Message", exact: true }).fill("Queued identical");
    await bob.getByRole("button", { name: "Steer", exact: true }).click();
    await expect(bob.locator(".rail-queued .queued-author")).toHaveText(["bob", "alice"]);
    await alice.evaluate(() => {
      const target = window as Window & { revokedPreviewCount?: number }; target.revokedPreviewCount = 0;
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = (url) => { target.revokedPreviewCount = (target.revokedPreviewCount ?? 0) + 1; revoke(url); };
    });
    await alice.getByRole("textbox", { name: "Message", exact: true }).fill("Unsubmitted private draft");
    await alice.locator('input[type="file"]').setInputFiles({ name: "private-preview.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64") });
    await expect(alice.locator(".image-preview")).toHaveCount(1);
    await admin.goto("/"); await login(admin, "admin");
    await workspaceRow(admin, "Shared sandbox workspace").click();
    await openMembers(admin);
    await admin.getByRole("checkbox", { name: "alice", exact: true }).uncheck();
    await admin.getByRole("button", { name: "Save members", exact: true }).click();
    await expect(alice.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
    await expect(alice.locator(".message-user")).toHaveCount(0);
    await expect(alice.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
    await expect(alice.locator(".image-preview")).toHaveCount(0);
    expect(await alice.evaluate(() => (window as Window & { revokedPreviewCount?: number }).revokedPreviewCount)).toBeGreaterThan(0);
    await selectShared(bob);
    await pickerRow(bob, "Before revoke", "Running").click();
    await expect(bob.locator(".rail-queued .queued-author")).toHaveText(["bob", "alice"]);
    writeFileSync(path.join(controls, "preparation-release"), "release");
    await expect(bob.locator(".message-user .message-heading strong")).toHaveText(["alice", "alice", "bob", "alice"]);
    await expect(bob.locator(".message-user").nth(1)).toContainText("Hold provider before revoke");
    await expect(bob.locator(".message-assistant")).toHaveCount(4);
    await expect(alice.locator(".message-user")).toHaveCount(0);
    // Restore the grant via the real atomic command, never a test HTTP endpoint.
    await workspaceRow(admin, "Shared sandbox workspace").click();
    await openMembers(admin);
    await admin.getByRole("checkbox", { name: "alice", exact: true }).check();
    await admin.getByRole("button", { name: "Save members", exact: true }).click();
    await expect(alice.getByRole("button", { name: "Shared sandbox workspace", exact: true })).toBeVisible();
    await expect(alice.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
  } finally {
    writeFileSync(path.join(controls, "preparation-release"), "release");
    await aliceContext.close(); await bobContext.close(); await adminContext.close();
  }
});

test("logout during actual native SDK input preparation stops requester recovery but not admitted shared work", async ({ browser }) => {
  const controls = process.env.CHATWCA_AUTH_BROWSER_CONTROL_DIR;
  if (!controls) throw new Error("Real fixture control directory missing");
  for (const name of ["preparation-entered", "preparation-release"]) rmSync(path.join(controls, name), { force: true });
  const requesterContext = await browser.newContext(); const peerContext = await browser.newContext();
  try {
    const requester = await requesterContext.newPage(); const peer = await peerContext.newPage();
    await requester.goto("/"); await login(requester, "admin");
    await workspaceRow(requester, "Private administrative workspace").click();
    await requester.getByRole("button", { name: "New conversation", exact: true }).click();
    await submit(requester, "Before native preparation");
    await peer.goto("/"); await login(peer, "admin");
    await workspaceRow(peer, "Private administrative workspace").click();
    await peer.locator("button.workspace-picker-row").filter({ hasText: "Before native preparation" }).first().click();
    await requester.getByRole("textbox", { name: "Message", exact: true }).fill("Hold preparation before revoke");
    await requester.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => existsSync(path.join(controls, "preparation-entered"))).toBe(true);
    await requester.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(requester.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
    writeFileSync(path.join(controls, "preparation-release"), "release");
    await expect(peer.locator(".message-user .message-heading strong")).toHaveText(["admin", "admin"]);
    await expect(peer.locator(".message-user").last()).toContainText("Hold preparation before revoke");
    await expect(peer.locator(".message-assistant")).toHaveCount(2);
    await expect(requester.locator(".message-user")).toHaveCount(0);
  } finally {
    writeFileSync(path.join(controls, "preparation-release"), "release");
    await requesterContext.close(); await peerContext.close();
  }
});

test("a delayed real config response cannot restore the prior account after same-tab switch", async ({ page }) => {
  let entered!: () => void; const intercepted = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  await page.route("**/api/config", async (route) => {
    if (!first) { await route.continue(); return; }
    first = false;
    const response = await route.fetch(); entered(); await held;
    await route.fulfill({ response }).catch(() => undefined); // Aborted old fetch is expected.
  });
  try {
    await page.goto("/"); await login(page, "admin"); await intercepted;
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await login(page, "empty");
    await expect(page.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
    release();
    await expect(signedInAs(page, "empty")).toBeVisible();
    await expect(page.getByRole("button", { name: /Private administrative workspace|Jobs|Add/ })).toHaveCount(0);
  } finally { release(); }
});

test("server-side logout closes an idle socket and stops auth reconnect without a tab broadcast", async ({ page }) => {
  await page.clock.install(); let sockets = 0; page.on("websocket", () => { sockets += 1; });
  await page.goto("/"); await login(page, "empty");
  await expect(page.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
  const response = await page.request.get("/api/auth/session");
  const session = await response.json() as { csrfToken: string };
  const logout = await page.request.post("/api/auth/logout", { headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": session.csrfToken } });
  expect(logout.status()).toBe(204);
  await expect(page.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
  const count = sockets; await page.clock.fastForward(30_000); expect(sockets).toBe(count);
});

test("a real disposable server restart invalidates the cookie and clears the existing private shell", async ({ page, authenticatedServer }) => {
  await page.goto("/"); await login(page, "admin");
  await expect(workspaceRow(page, "Private administrative workspace")).toBeVisible();
  await authenticatedServer.restart();
  const checked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/session");
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
  expect((await checked).status()).toBe(401);
  await expect(page.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Private administrative workspace/ })).toHaveCount(0);
});

test("failed logout stays locally signed out across focus and tabs until explicit retry", async ({ page, context }) => {
  await page.goto("/"); await login(page, "admin");
  const other = await context.newPage(); await other.goto("/"); await expect(signedInAs(other, "admin")).toBeVisible();
  let attempts = 0;
  await page.route("**/api/auth/logout", async (route) => { attempts += 1; if (attempts === 1) await route.abort("failed"); else await route.continue(); });
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Sign out could not be confirmed");
  await expect(other.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
  await other.bringToFront();
  await expect(signedInAs(other, "admin")).toHaveCount(0);
  expect(attempts).toBe(1);
  await page.getByRole("button", { name: "Retry sign out", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("absolute session expiry evicts the private shell without extending on activity", async ({ page }) => {
  await page.clock.install();
  await page.goto("/"); await login(page, "empty");
  await expect(page.getByText("No workspaces assigned; contact an administrator")).toBeVisible();
  await page.clock.fastForward(72 * 60 * 60 * 1000 + 60_000);
  await expect(page.getByRole("heading", { name: "Sign in to ChatWCA" })).toBeVisible();
  await expect(signedInAs(page, "empty")).toHaveCount(0);
});

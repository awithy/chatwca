import { networkInterfaces } from "node:os";

import { expect, test } from "@playwright/test";

import {
  createConversation,
  deleteSelectedConversation,
  openConversationActions,
  submitAndWait,
  waitForConnected,
} from "./helpers.js";

const port = Number(process.env.CHATWCA_BROWSER_TEST_PORT ?? 28787);

function lanAddress(): string {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) return address.address;
    }
  }
  throw new Error("A non-loopback IPv4 address is required for the LAN browser test");
}

test("keyboard focus and primary chat controls remain operable", async ({ page }) => {
  await waitForConnected(page);
  const addButton = page.getByRole("button", { name: "Add workspace", exact: true });
  await addButton.focus();
  await page.keyboard.press("Enter");
  const name = page.getByLabel("Name");
  await expect(name).toBeFocused();
  await name.fill("Keyboard workspace");
  await page.keyboard.press("Tab");
  const path = page.getByLabel("Directory path");
  await expect(path).toBeFocused();
  await path.fill("/tmp/chatwca-browser-keyboard");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Security profile", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("checkbox", { name: /Network Brain Search/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Store sessions in this workspace")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(addButton).toBeFocused();

  await createConversation(page);
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(composer).toBeEnabled();
  await expect(composer).toBeFocused();
  await composer.fill("Stream slowly for keyboard controls");
  await page.keyboard.press("Shift+Enter");
  await expect(page.locator(".message-user")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Attach images" })).toBeEnabled();
  await expect(page.locator(".composer")).toHaveCSS("border-color", "rgb(124, 140, 255)");

  await page.keyboard.press("Enter");
  await expect(page.locator(".title-status")).toContainText("Running");
  const delivery = page.getByRole("radiogroup", { name: "Prompt delivery", exact: true });
  await expect(delivery.getByRole("radio", { name: "Steer", exact: true })).toBeVisible();
  await expect(delivery.getByRole("radio", { name: "Steer", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(delivery.getByRole("radio", { name: "Follow up", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Steer", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();
  await composer.fill("Queue this next keyboard prompt");
  await delivery.getByRole("radio", { name: "Follow up", exact: true }).click();
  await page.getByRole("button", { name: "Follow up", exact: true }).click();
  await expect(page.locator(".composer [role=status]")).toHaveText("1 follow-up prompt queued");
  await page.getByRole("button", { name: "Abort" }).click();
  await expect(page.locator(".title-status")).toContainText("Idle");
  await openConversationActions(page);
  await expect(page.getByRole("button", { name: "Close session", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
  await deleteSelectedConversation(page);
});

test("responsive layout prioritizes chat and moves navigation and actions into mobile menus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForConnected(page);

  const sidebar = page.locator(".app-sidebar");
  const openSidebar = page.getByRole("button", { name: "Open workspaces and conversations" });
  await expect(openSidebar).toBeVisible();
  await expect(sidebar).not.toBeInViewport();
  await expect(page.getByRole("navigation", { name: "Application sections", exact: true })).not.toBeInViewport();
  const palette = await page.evaluate(() => ({
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    background: getComputedStyle(document.body).backgroundColor,
    fits: document.documentElement.scrollWidth <= window.innerWidth,
  }));
  expect(palette).toEqual({
    colorScheme: "dark",
    background: "rgb(11, 13, 18)",
    fits: true,
  });

  await openSidebar.click();
  await expect(sidebar).toBeInViewport();
  const sections = sidebar.getByRole("navigation", { name: "Application sections", exact: true });
  await expect(sections.getByRole("button", { name: "Conversations" })).toHaveAttribute("aria-current", "page");
  await sections.getByRole("button", { name: "Jobs" }).click();
  await expect(page.getByRole("heading", { name: "Scheduled jobs" })).toBeVisible();
  await expect(sidebar).not.toBeInViewport();
  await openSidebar.click();
  await expect(sidebar).toBeInViewport();
  await sections.getByRole("button", { name: "Conversations" }).click();
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();
  await expect(sidebar).not.toBeInViewport();

  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.locator(".top-bar-actions")).toBeHidden();
  await expect(page.locator(".conversation-panel")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open conversation actions" })).toBeVisible();
  const layout = await page.evaluate(() => ({
    contentHeight: document.querySelector<HTMLElement>(".conversation-content")?.getBoundingClientRect().height ?? 0,
    timelineHeight: document.querySelector<HTMLElement>(".message-timeline")?.getBoundingClientRect().height ?? 0,
  }));
  expect(layout.contentHeight).toBeGreaterThan(750);
  expect(layout.timelineHeight).toBeGreaterThan(600);

  await page.getByRole("button", { name: "Open conversation actions" }).click();
  const actions = page.getByRole("region", { name: "Conversation actions" });
  await expect(actions).toHaveJSProperty("tagName", "SECTION");
  await expect(actions.getByRole("button", { name: "New conversation" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Rename" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Close session", exact: true })).toBeEnabled();
  await expect(actions.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
  // The properties cards move into the sheet at ≤720px.
  await expect(actions.locator(".security-card")).toBeVisible();
  await expect(actions.locator(".usage-card")).toContainText("Messages");
  await actions.getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("Conversation title", { exact: true }).fill("Mobile conversation");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".top-bar .crumb-title strong")).toHaveText("Mobile conversation");

  await page.getByRole("button", { name: "Open conversation actions" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("region", { name: "Conversation actions" }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();
});

test("compact desktop keeps the narrow sidebar beside the content and drawers only at phone widths", async ({ page }) => {
  const sidebar = page.locator(".app-sidebar");
  const openSidebar = page.getByRole("button", { name: "Open workspaces and conversations" });
  const measure = () => page.evaluate(() => {
    const aside = document.querySelector<HTMLElement>(".app-sidebar");
    const main = document.querySelector<HTMLElement>(".shell-main");
    if (aside === null || main === null) throw new Error("Expected the application shell");
    const asideRect = aside.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    return {
      sidebarLeft: asideRect.left,
      sidebarRight: asideRect.right,
      sidebarWidth: asideRect.width,
      mainLeft: mainRect.left,
      mainRight: mainRect.right,
      viewportWidth: window.innerWidth,
      fits: document.documentElement.scrollWidth <= window.innerWidth,
    };
  });

  await page.setViewportSize({ width: 800, height: 720 });
  await waitForConnected(page);
  for (const width of [800, 900]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(sidebar).toBeInViewport();
    await expect(page.getByRole("navigation", { name: "Application sections", exact: true })).toBeVisible();
    await expect(openSidebar).toBeHidden();
    await expect(page.locator(".shell-backdrop")).toHaveCount(0);
    const layout = await measure();
    expect(layout.sidebarLeft).toBe(0);
    expect(layout.sidebarWidth).toBe(190);
    expect(layout.mainLeft).toBeGreaterThanOrEqual(layout.sidebarRight);
    expect(layout.mainRight).toBeLessThanOrEqual(layout.viewportWidth);
    expect(layout.fits).toBe(true);
  }

  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeEnabled();
  await expect(sidebar).toBeInViewport();

  await page.setViewportSize({ width: 720, height: 720 });
  await expect(openSidebar).toBeVisible();
  await expect(sidebar).not.toBeInViewport();
  const drawerLayout = await measure();
  expect(drawerLayout.mainLeft).toBe(0);
  expect(drawerLayout.fits).toBe(true);
  await openSidebar.click();
  await expect(sidebar).toHaveClass(/is-open/);
  await expect(sidebar).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(sidebar).not.toHaveClass(/is-open/);
  await expect(openSidebar).toBeFocused();
  await deleteSelectedConversation(page);
});

test("long generated conversation titles do not push the chat workspace out of view", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  await waitForConnected(page);
  await createConversation(page);

  const prompt = [
    "Explain how this deliberately long initial prompt becomes a conversation title",
    "while the message timeline and composer remain inside the visible chat workspace",
    "instead of being pushed beyond the right edge of a laptop-sized viewport.",
  ].join(" ");
  await submitAndWait(page, prompt);
  await expect(page.getByRole("heading", { name: prompt })).toBeVisible();

  const layout = await page.evaluate(() => {
    const conversationPage = document.querySelector<HTMLElement>(".conversation-page");
    const header = document.querySelector<HTMLElement>(".top-bar");
    const content = document.querySelector<HTMLElement>(".conversation-content");
    const composer = document.querySelector<HTMLElement>(".composer");
    const title = document.querySelector<HTMLElement>(".conversation-title-row h1");
    const crumbTitle = document.querySelector<HTMLElement>(".top-bar .crumb-title strong");
    if (
      conversationPage === null || header === null || content === null ||
      composer === null || title === null || crumbTitle === null
    ) {
      throw new Error("Expected an open conversation layout");
    }

    return {
      page: conversationPage.getBoundingClientRect().toJSON(),
      header: header.getBoundingClientRect().toJSON(),
      content: content.getBoundingClientRect().toJSON(),
      composer: composer.getBoundingClientRect().toJSON(),
      titleIsTruncated: title.scrollWidth > title.clientWidth,
      crumbIsTruncated: crumbTitle.scrollWidth > crumbTitle.clientWidth,
    };
  });

  expect(layout.header.height).toBeLessThanOrEqual(46);
  expect(layout.header.right).toBeLessThanOrEqual(layout.page.right);
  expect(layout.crumbIsTruncated).toBe(true);
  expect(layout.content.right).toBeLessThanOrEqual(layout.page.right);
  expect(layout.composer.left).toBeGreaterThanOrEqual(layout.page.left);
  expect(layout.composer.right).toBeLessThanOrEqual(layout.page.right);
  expect(layout.titleIsTruncated).toBe(true);
  await deleteSelectedConversation(page);
});

test("long conversation history scrolls without pushing the sidebar footer below the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await waitForConnected(page);
  await expect(page.locator(".recent-row").first()).toBeVisible();

  const layout = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".sidebar-scroll");
    const sidebar = document.querySelector<HTMLElement>(".app-sidebar");
    const footer = document.querySelector<HTMLElement>(".sidebar-footer");
    if (list === null || sidebar === null || footer === null) {
      throw new Error("Expected the populated conversation sidebar");
    }
    const listItems = list.querySelector<HTMLElement>(".recent-list");
    const firstRow = listItems?.querySelector("li");
    if (listItems === null || firstRow === null || firstRow === undefined) {
      throw new Error("Expected conversation history rows");
    }

    for (let index = 0; index < 60; index += 1) {
      listItems.append(firstRow.cloneNode(true));
    }

    return {
      viewportHeight: window.innerHeight,
      sidebarBottom: sidebar.getBoundingClientRect().bottom,
      footerBottom: footer.getBoundingClientRect().bottom,
      listClientHeight: list.clientHeight,
      listScrollHeight: list.scrollHeight,
    };
  });

  expect(layout.listScrollHeight).toBeGreaterThan(layout.listClientHeight);
  expect(layout.sidebarBottom).toBeLessThanOrEqual(layout.viewportHeight);
  expect(layout.footerBottom).toBeLessThanOrEqual(layout.viewportHeight);
});

test("serves HTTP and same-authority WebSockets through a non-loopback host", async ({ page }) => {
  const host = lanAddress();
  const readyFrames: unknown[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string") return;
    const frame = JSON.parse(payload) as { type?: string };
    if (frame.type === "ready") readyFrames.push(frame);
  }));
  expect(host).not.toMatch(/^127\./);
  await page.goto(`http://${host}:${String(port)}/`);
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Select a workspace" })).toBeVisible();
  const health = await page.request.get(
    `http://${host}:${String(port)}/api/health`,
  );
  expect(health.ok()).toBe(true);
  await expect(health.json()).resolves.toEqual({ ready: true });
  // Health is deliberately minimal/public; authenticated WS carries version.
  expect(readyFrames).toEqual([expect.objectContaining({ type: "ready", serverVersion: "browser-fixture" })]);
});

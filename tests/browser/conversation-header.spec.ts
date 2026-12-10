import { expect, test, type Page } from "@playwright/test";
import {
  DEFAULT_WORKSPACE_PATH,
  createConversation,
  deleteSelectedConversation,
  openSidebarIfCollapsed,
  submitAndWait,
  waitForConnected,
  workspaceRow,
} from "./helpers.js";

const PANEL_STORAGE_KEY = "chatwca.ui.propertiesPanel";

function topBarButton(page: Page, name: string) {
  return page.locator(".top-bar-actions").getByRole("button", { name, exact: true });
}

test("top bar holds the conversation actions and the title block renames inline", async ({ page }) => {
  await waitForConnected(page);
  await createConversation(page);
  const topBar = page.locator(".top-bar");
  const edit = page.getByRole("button", { name: "Edit conversation title" });

  await expect(page.locator(".title-status")).toContainText("Idle");
  await expect(page.locator(".conversation-subtitle")).toHaveText(`${DEFAULT_WORKSPACE_PATH} · 0 messages`);
  for (const width of [1280, 900, 800]) {
    await page.setViewportSize({ width, height: 720 });
    expect((await topBar.boundingBox())?.height).toBeLessThanOrEqual(46);
    for (const name of ["New in Browser workspace", "Delete", "Close session", "Toggle conversation details"]) {
      await expect(topBarButton(page, name)).toBeInViewport();
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // Keyboard: the pencil opens the inline form; Escape cancels and returns focus to the pencil.
  await edit.focus();
  await page.keyboard.press("Enter");
  const titleInput = page.getByLabel("Conversation title", { exact: true });
  await expect(titleInput).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(titleInput).toHaveCount(0);
  await expect(edit).toBeFocused();

  await edit.click();
  await titleInput.fill("Compact conversation");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Compact conversation" })).toBeVisible();
  await expect(page.locator(".top-bar .crumb-title strong")).toHaveText("Compact conversation");
  await expect(edit).toBeFocused();

  const recent = page.getByRole("region", { name: "Recent" }).getByRole("button", { name: /Compact conversation/ });
  await expect(recent).toHaveCount(0); // A title alone has not materialized a Pi session.
  await submitAndWait(page, "Persist the renamed conversation");
  await expect(recent).toBeVisible();

  // The breadcrumb returns to the workspace picker.
  await page.getByRole("button", { name: "Back to Browser workspace" }).click();
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();
  await recent.click();
  await expect(page.getByRole("heading", { name: "Compact conversation" })).toBeVisible();
  await deleteSelectedConversation(page);
});

test("top-bar actions preserve active-run restrictions", async ({ page }) => {
  await waitForConnected(page);
  await createConversation(page);
  await page.getByRole("textbox", { name: "Message" }).fill("Stream slowly for compact header controls");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".title-status")).toContainText("Running");
  await expect(page.locator(".conversation-panel .prop-status")).toContainText(/Running · \d+s/);
  await expect(topBarButton(page, "Close session")).toBeDisabled();
  await expect(topBarButton(page, "Delete")).toBeDisabled();
  await page.getByRole("button", { name: "Abort", exact: true }).click();
  await expect(page.locator(".title-status")).toContainText("Idle");
  await expect(topBarButton(page, "Close session")).toBeEnabled();
  await expect(topBarButton(page, "Delete")).toBeEnabled();
  await deleteSelectedConversation(page);
});

test("properties panel shows facts, persists its toggle across reloads and is a drawer at ≤1050px", async ({ page }) => {
  const prompt = "Properties panel persistence";
  await waitForConnected(page);
  await createConversation(page);
  await submitAndWait(page, prompt);

  const panel = page.getByRole("complementary", { name: "Conversation details" });
  const toggle = page.getByRole("button", { name: "Toggle conversation details" });
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator(".prop-status")).toContainText("Idle");
  await expect(panel).toContainText("Browser workspace");
  await expect(panel.locator(".security-card")).toHaveAttribute("aria-label", /^Conversation security: /);
  await expect(panel.locator(".usage-card .stat").filter({ hasText: "Messages" })).toContainText("2");
  await expect(page.locator(".conversation-subtitle")).toContainText("2 messages");

  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate((key) => localStorage.getItem(key), PANEL_STORAGE_KEY)).toBe("closed");

  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await openSidebarIfCollapsed(page);
  await workspaceRow(page, "Browser workspace").click();
  await page.getByRole("region", { name: "Recent" }).getByRole("button", { name: new RegExp(prompt) }).click();
  await expect(page.locator(".title-status")).toContainText("Idle");
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(panel).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), PANEL_STORAGE_KEY)).toBe("open");

  // ≤1050px: a transient drawer, closed until toggled; the stored value is untouched.
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(panel).toHaveCount(0);
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveClass(/is-drawer/);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.getByRole("button", { name: "Close conversation details" }).click();
  await expect(panel).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), PANEL_STORAGE_KEY)).toBe("open");

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(panel).toBeVisible();
  await deleteSelectedConversation(page);
});

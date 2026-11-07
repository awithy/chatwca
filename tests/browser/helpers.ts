import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export function releaseBackgroundProvider(): void {
  const controls = process.env.CHATWCA_BROWSER_CONTROL_DIR;
  if (!controls) throw new Error("Disposable browser provider controls missing");
  writeFileSync(path.join(controls, "background-release"), "release");
}

export const DEFAULT_WORKSPACE_PATH = "/tmp/chatwca-browser-workspace";

export async function waitForConnected(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  const mobileMenu = page.getByRole("button", { name: "Open workspaces and conversations" });
  if (await mobileMenu.isVisible()) await mobileMenu.click();
  await page.getByRole("button", { name: /Browser workspace/ }).first().click();
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();
}

export async function createConversation(page: Page): Promise<void> {
  await page.getByRole("button", { name: /New conversation in Browser workspace/ }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeEnabled();
  await expect(page.locator(".conversation-workspace-path")).toContainText(
    DEFAULT_WORKSPACE_PATH,
  );
}

export async function submitAndWait(
  page: Page,
  prompt: string,
): Promise<void> {
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".header-status")).toContainText("Running");
  await expect(page.locator(".message-assistant").last()).toContainText(
    `Deterministic response to: ${prompt}`,
  );
  await expect(page.locator(".header-status")).toContainText("Idle");
}

export async function openConversationActions(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "More conversation actions" }).or(
    page.getByRole("button", { name: "Open conversation actions" }),
  )).toBeVisible();
  const desktop = page.locator(".conversation-header-actions");
  if (await desktop.isVisible()) {
    if (await desktop.getAttribute("open") === null) {
      await page.getByRole("button", { name: "More conversation actions" }).click();
    }
  } else if (!await page.getByRole("region", { name: "Conversation actions" }).isVisible()) {
    await page.getByRole("button", { name: "Open conversation actions" }).click();
  }
}

export async function deleteSelectedConversation(page: Page): Promise<void> {
  await openConversationActions(page);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();
}

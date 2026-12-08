import { expect, test } from "@playwright/test";

import {
  createConversation,
  deleteSelectedConversation,
  releaseBackgroundProvider,
  waitForConnected,
} from "./helpers.js";

test("streams text while its background sidebar status remains authoritative", async ({ page }) => {
  const prompt = "Keep streaming in background";
  await waitForConnected(page);
  await createConversation(page);

  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".header-status")).toContainText("Running");
  await expect(page.locator(".message-assistant").last()).toContainText("Deterministic response");

  // The background conversation's status lives in its sidebar Recent row
  // (status ring + description) and must track the server, not the foreground view.
  const backgroundRow = page.locator("button.recent-row").filter({ has: page.getByText(prompt, { exact: true }) });
  await page.locator("button.recent-row").filter({ has: page.getByText("Image behavior", { exact: true }) }).click();
  await expect(page.getByRole("heading", { name: "Image behavior" })).toBeVisible();
  await expect(backgroundRow).not.toHaveAttribute("aria-current", "true");
  await expect(backgroundRow).toHaveAccessibleDescription(/^Running · Browser workspace · /);
  await expect(backgroundRow.locator(".status-ring-running")).toHaveCount(1);
  releaseBackgroundProvider();
  await expect(backgroundRow).toHaveAccessibleDescription(/^Idle · Browser workspace · /, { timeout: 3_000 });
  await expect(backgroundRow.locator(".status-ring-idle")).toHaveCount(1);
  await expect(backgroundRow.locator(".status-ring-running")).toHaveCount(0);

  await backgroundRow.click();
  await expect(page.locator(".message-assistant").last()).toContainText(
    `Deterministic response to: ${prompt}`,
  );
  await deleteSelectedConversation(page);
});

test("thinking and linked tool details are collapsed until explicitly expanded", async ({ page }) => {
  await waitForConnected(page);
  await page.locator(".workspace-picker-row").filter({ hasText: "Thinking and tools" }).click();

  const thinking = page.locator("details.thinking-block");
  const tool = page.locator("details.tool-call-card");
  await expect(thinking).not.toHaveAttribute("open", "");
  await expect(tool).not.toHaveAttribute("open", "");
  await expect(thinking.locator(".thinking-content")).toBeHidden();
  await expect(tool.locator(".tool-card-body")).toBeHidden();

  await thinking.locator("summary").click();
  await expect(thinking).toHaveAttribute("open", "");
  await expect(thinking.locator(".thinking-content")).toContainText("deterministic reasoning");

  await tool.locator("summary").click();
  await expect(tool).toHaveAttribute("open", "");
  await expect(tool.getByText("deterministic tool output")).toBeVisible();
  await tool.locator("summary").click();
  await expect(tool.locator(".tool-card-body")).toBeHidden();

  const generated = page.getByRole("img", { name: "Generated fixture" });
  await expect(generated).toBeVisible();
  await expect.poll(async () => await generated.evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0);
  await expect(generated).toHaveAttribute(
    "src",
    "/api/conversations/browser-rich-conversation/workspace-images?path=generated.png",
  );
});

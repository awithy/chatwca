import { expect, test } from "@playwright/test";

import { createConversation, deleteSelectedConversation, waitForConnected } from "./helpers.js";

test("renders Pi's math with bundled fonts and scrolls wide equations on mobile", async ({ page }) => {
  await waitForConnected(page);
  await createConversation(page);

  // The deterministic provider echoes this text in its reply.
  const prompt = [
    "Inline $E = mc^2$ and a wide equation:",
    "",
    "$$",
    Array.from({ length: 16 }, (_, i) => `x_{${i + 1}}`).join(" + "),
    "$$",
  ].join("\n");
  await page.getByRole("textbox", { name: "Message" }).fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.locator(".message-user .message-text")).toContainText("$E = mc^2$");
  const reply = page.locator(".message-assistant .message-markdown");
  await expect(reply.locator("p .katex-html")).toBeVisible();
  const display = reply.locator(".katex-display");
  await expect(display.locator(".katex-html")).toBeVisible();
  await expect(page.locator(".title-status")).toContainText("Idle");
  expect(await page.evaluate(async () => {
    const fonts = await document.fonts.ready;
    return [...fonts].some((face) => face.family === "KaTeX_Main" && face.status === "loaded");
  })).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  const layout = await display.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return { left, right, viewport: window.innerWidth, overflow: element.scrollWidth - element.clientWidth };
  });
  expect(layout.left).toBeGreaterThanOrEqual(0);
  expect(layout.right).toBeLessThanOrEqual(layout.viewport);
  expect(layout.overflow).toBeGreaterThan(0);
  expect(await display.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollLeft;
  })).toBeGreaterThan(0);

  await deleteSelectedConversation(page);
});

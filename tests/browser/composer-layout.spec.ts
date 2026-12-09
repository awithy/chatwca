import { expect, test } from "@playwright/test";
import { createConversation, deleteSelectedConversation, waitForConnected } from "./helpers.js";

test("composer uses two lines and compact controls on desktop and mobile", async ({ page }) => {
  await waitForConnected(page);
  await createConversation(page);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toHaveAttribute("rows", "2");

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await input.fill("First line");
    await input.press("Shift+Enter");
    await input.pressSequentially("Second line");
    await expect(input).toHaveValue("First line\nSecond line");
    await expect(page.locator(".message-user")).toHaveCount(0);
    const bounds = await input.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(40);
    expect(bounds?.height).toBeLessThanOrEqual(60);
    expect((await page.locator(".composer").boundingBox())?.height).toBeLessThanOrEqual(120);
    for (const name of ["Attach images", "Send"]) {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeEnabled();
      await expect(button).toBeInViewport();
      expect((await button.boundingBox())?.height).toBeLessThanOrEqual(30);
    }
  }
  await deleteSelectedConversation(page);
});

test("streaming controls share the smaller button sizing without overflowing", async ({ page }) => {
  await waitForConnected(page);
  await createConversation(page);
  await page.getByRole("textbox", { name: "Message" }).fill("Stream slowly for compact composer controls");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".title-status")).toContainText("Running");
  const delivery = page.getByRole("radiogroup", { name: "Prompt delivery", exact: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const controls = [
      delivery.getByRole("radio", { name: "Steer", exact: true }),
      delivery.getByRole("radio", { name: "Follow up", exact: true }),
      page.getByRole("button", { name: "Steer", exact: true }),
      page.getByRole("button", { name: "Attach images", exact: true }),
      page.getByRole("button", { name: "Abort", exact: true }),
    ];
    for (const control of controls) {
      await expect(control).toBeInViewport();
      expect((await control.boundingBox())?.height).toBeLessThanOrEqual(30);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.getByRole("button", { name: "Abort", exact: true }).click();
  await expect(page.locator(".title-status")).toContainText("Idle");
  await deleteSelectedConversation(page);
});

// Long prompts keep the fixture's echoed reply streaming for several seconds.
const slowPadding = " with enough padding words to keep the deterministic reply streaming for a while".repeat(3);

test("Enter steers by default while streaming and follows up after switching delivery mode", async ({ page }) => {
  await waitForConnected(page);
  await createConversation(page);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill(`Stream slowly for keyboard delivery${slowPadding}`);
  await input.press("Enter");
  await expect(page.locator(".title-status")).toContainText("Running");

  const delivery = page.getByRole("radiogroup", { name: "Prompt delivery", exact: true });
  const steerRadio = delivery.getByRole("radio", { name: "Steer", exact: true });
  const followUpRadio = delivery.getByRole("radio", { name: "Follow up", exact: true });
  await expect(steerRadio).toHaveAttribute("aria-checked", "true");
  await expect(followUpRadio).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("button", { name: "Steer", exact: true })).toBeVisible();

  // Enter while streaming steers the current run: the draft clears and the prompt reaches the timeline.
  await input.fill(`Stream slowly steering guidance${slowPadding}`);
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(page.locator(".rail-queued.queued-steering, .message-user").filter({ hasText: "Stream slowly steering guidance" }).first()).toBeVisible();

  // Clicking the radio switches the primary action.
  await followUpRadio.click();
  await expect(followUpRadio).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("button", { name: "Follow up", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Steer", exact: true })).toHaveCount(0);

  // Arrow keys move between radios with a roving selection.
  await followUpRadio.press("ArrowRight");
  await expect(steerRadio).toHaveAttribute("aria-checked", "true");
  await expect(steerRadio).toBeFocused();
  await expect(page.getByRole("button", { name: "Steer", exact: true })).toBeVisible();
  await steerRadio.press("ArrowRight");
  await expect(followUpRadio).toHaveAttribute("aria-checked", "true");
  await expect(followUpRadio).toBeFocused();
  await expect(page.getByRole("button", { name: "Follow up", exact: true })).toBeVisible();

  // Enter now queues a follow-up.
  await expect(page.locator(".title-status")).toContainText("Running");
  await input.fill("Queued keyboard follow-up");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(page.locator(".rail-queued.queued-follow-up").filter({ hasText: "Queued keyboard follow-up" })).toContainText("Follow-up prompt queued");
  await expect(page.locator(".composer [role=status]")).toHaveText("1 follow-up prompt queued");

  await page.getByRole("button", { name: "Abort", exact: true }).click();
  await expect(page.locator(".title-status")).toContainText("Idle");
  await deleteSelectedConversation(page);
});

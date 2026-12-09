import { expect, test, type Locator } from "@playwright/test";
import { createConversation, openSidebarIfCollapsed, waitForConnected, workspaceRow } from "./helpers.js";

async function heightOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Expected a rendered element");
  return box.height;
}

for (const width of [1280, 390]) {
  test(`compact sidebar keeps rows within budget, scrolls one region and pins the footer (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await waitForConnected(page);
    // A live conversation gives Recent at least one row.
    await createConversation(page);
    await openSidebarIfCollapsed(page);

    const sidebar = page.getByRole("complementary", { name: "Workspaces and conversations" });
    await expect(sidebar).toBeInViewport();
    const recentRow = sidebar.locator("button.recent-row").first();
    await expect(recentRow).toBeVisible();

    // Design doc §10: 28px nav and workspace rows, 40px Recent rows (+1px for rounding).
    expect((await sidebar.boundingBox())?.width).toBeLessThanOrEqual(width === 390 ? 280 : 232);
    expect(await heightOf(sidebar.locator(".sidebar-brand-row"))).toBeLessThanOrEqual(40);
    const navItems = sidebar.getByRole("navigation", { name: "Application sections" }).getByRole("button");
    expect(await navItems.count()).toBeGreaterThan(0);
    for (const item of await navItems.all()) {
      expect(await heightOf(item)).toBeLessThanOrEqual(29);
    }
    expect(await heightOf(workspaceRow(page, "Browser workspace"))).toBeLessThanOrEqual(29);
    // The row is the list item; its button's ::after covers the whole row, meta line included.
    expect(await heightOf(sidebar.locator(".recent-item").first())).toBeLessThanOrEqual(41);
    expect(await heightOf(sidebar.getByRole("button", { name: "Add workspace", exact: true }))).toBeLessThanOrEqual(21);
    // The `⋯` trigger is 24px, enlarged to a 32px touch target in the drawer.
    expect(await heightOf(sidebar.getByRole("button", { name: "Workspace actions for Browser workspace" })))
      .toBeLessThanOrEqual(width === 390 ? 33 : 25);

    // Pad both lists so the shared scroll region overflows, even on a short screen.
    await page.evaluate(() => {
      for (const selector of [".app-sidebar .recent-list", ".app-sidebar .workspace-list"]) {
        const list = document.querySelector(selector);
        const row = list?.firstElementChild;
        if (!list || !row) throw new Error("Expected populated sidebar lists");
        for (let i = 0; i < 40; i++) list.append(row.cloneNode(true));
      }
    });
    await page.setViewportSize({ width, height: 480 });
    await expect(sidebar).toBeInViewport();

    const scroller = sidebar.locator(".sidebar-scroll");
    expect(await scroller.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
    expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    // Only `.sidebar-scroll` scrolls; the sidebar around it clips instead of scrolling.
    expect(await scroller.evaluate(el => getComputedStyle(el).overflowY)).toBe("auto");
    expect(await sidebar.evaluate(el => getComputedStyle(el).overflowY)).toBe("hidden");

    const footer = sidebar.locator(".sidebar-footer");
    await expect(footer).toBeInViewport({ ratio: 1 });
    await expect(footer.getByRole("button", { name: "Sign out" })).toBeInViewport();

    expect(await scroller.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await sidebar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("long workspace names and paths stay compact with full values available as tooltips", async ({ page }) => {
  await waitForConnected(page);
  const name = "A deliberately long workspace name for the compact sidebar layout";
  const path = `/tmp/chatwca-browser-sidebar/${"long-directory-name/".repeat(8)}project`;
  await page.getByRole("button", { name: "Add workspace", exact: true }).click();
  const form = page.getByRole("form", { name: "Create workspace" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Directory path").fill(path);
  await form.getByRole("button", { name: "Add workspace", exact: true }).click();
  const row = workspaceRow(page, name);
  await expect(row).toBeVisible();
  // The name is ellipsised with a tooltip; the path is no longer visible text but is the row's tooltip.
  await expect(row.locator("strong")).toHaveAttribute("title", name);
  await expect(row).toHaveAttribute("title", path);
  await expect(row.locator("code")).toHaveCount(0);
  expect(await heightOf(row)).toBeLessThanOrEqual(29);
  expect(await row.locator("strong").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await row.locator("strong").evaluate(el => getComputedStyle(el).textOverflow)).toBe("ellipsis");
  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  await page.getByRole("button", { name: `Workspace info ${name}` }).click();
  const info = page.getByRole("region", { name: `Workspace info for ${name}` });
  await expect(info).toContainText(path);
  await info.getByRole("button", { name: "Close", exact: true }).click();
  await expect(info).toBeHidden();
  await page.getByRole("button", { name: `Workspace actions for ${name}` }).click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: `Remove workspace ${name}` }).click();
  await expect(row).toHaveCount(0);
});

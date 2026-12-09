import { expect, test, type Locator, type Page } from "@playwright/test";
import type { SearchResponse, SearchStatus } from "../../src/shared/search.js";
import {
  appSection,
  createConversation,
  deleteSelectedConversation,
  waitForConnected,
  workspaceRow,
} from "./helpers.js";

const now = 1_790_870_400_000;

function jumpDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Jump to", exact: true });
}

function jumpInput(page: Page): Locator {
  return jumpDialog(page).getByRole("combobox", { name: "Jump to conversation, workspace or section", exact: true });
}

/** Conversation options are named "<title> <status> · <workspace> · <time>" (label in name). */
function jumpOption(page: Page, label: string): Locator {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return jumpDialog(page).getByRole("option", { name: new RegExp(`^${escaped}(?: |$)`) });
}

function jumpButton(page: Page): Locator {
  return page.getByRole("button", { name: "Jump to…", exact: true });
}

/** The active option is `aria-selected` and is the combobox's `aria-activedescendant`. */
async function expectActive(page: Page, option: Locator): Promise<void> {
  await expect(option).toHaveAttribute("aria-selected", "true");
  const id = await option.getAttribute("id");
  expect(id).toBeTruthy();
  await expect(jumpInput(page)).toHaveAttribute("aria-activedescendant", id!);
  await expect(jumpDialog(page).locator("[role=option][aria-selected=true]")).toHaveCount(1);
}

/** Creates a live conversation and gives it a unique title; it stays selected. */
async function createTitledConversation(page: Page, title: string): Promise<void> {
  await createConversation(page);
  await page.getByRole("button", { name: "Edit conversation title" }).click();
  await page.getByLabel("Conversation title", { exact: true }).fill(title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

async function expectConversationOpen(page: Page, title: string): Promise<void> {
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.locator(".top-bar .crumb-title strong")).toHaveText(title);
}

function status(): SearchStatus {
  return { mode: "optional", state: "ready", available: true, indexing: false, lastSucceededAt: now,
    errorCode: null, errorCount: 0, counts: { documents: 1, chunks: 1 }, indexer: null };
}

function searchResponse(): SearchResponse {
  return { cached: true, mode: "lexical", warnings: [], freshness: status(),
    rerank: { requested: false, applied: false, reason: "disabled" },
    results: [{ workspaceId: "browser-workspace", workspaceName: "Browser workspace", sessionId: "browser-rich-conversation",
      title: "Jump search result", modifiedAt: now,
      excerpts: [{ entryId: "rich-user-1", text: "jump search excerpt", role: "user", timestamp: now, indexedAt: now, truncated: false }] }] };
}

/** Turns Global Search on for this page, as `global-search.spec.ts` does. */
async function enableSearch(page: Page): Promise<void> {
  await page.route("**/api/config", async (route) => {
    const actual = await route.fetch();
    const envelope = await actual.json() as { role: "admin"; config: Record<string, unknown> };
    await route.fulfill({ json: { ...envelope, config: { ...envelope.config, search: { mode: "optional", state: "initializing", available: false, rerankAvailable: false } } } });
  });
  await page.route("**/api/search/status", (route) => route.fulfill({ json: status() }));
}

test("keyboard only: Ctrl+K opens, typing filters, arrows move the active option and Enter opens it", async ({ page }) => {
  await waitForConnected(page);
  await createTitledConversation(page, "Quokka jump alpha");
  await page.getByRole("button", { name: "Back to Browser workspace" }).click();
  await createTitledConversation(page, "Quokka jump beta");

  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.focus();
  await page.keyboard.press("Control+K");
  await expect(jumpDialog(page)).toBeVisible();
  await expect(jumpInput(page)).toBeFocused();

  await page.keyboard.type("quokka");
  const alpha = jumpOption(page, "Quokka jump alpha");
  const beta = jumpOption(page, "Quokka jump beta");
  await expect(jumpDialog(page).getByRole("option")).toHaveCount(2);
  // Newest first on equal scores.
  await expectActive(page, beta);
  await expect(beta.locator("mark")).toHaveText("Quokka");
  await expect(jumpDialog(page).getByRole("status")).toHaveText("2 results");

  await page.keyboard.press("ArrowDown");
  await expectActive(page, alpha);
  await page.keyboard.press("ArrowUp");
  await expectActive(page, beta);
  // Wraps both ways.
  await page.keyboard.press("ArrowUp");
  await expectActive(page, alpha);

  await page.keyboard.press("Enter");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expectConversationOpen(page, "Quokka jump alpha");
  await deleteSelectedConversation(page);

  await page.keyboard.press("Control+K");
  await page.keyboard.type("quokka beta");
  await expectActive(page, jumpOption(page, "Quokka jump beta"));
  await page.keyboard.press("Enter");
  await expectConversationOpen(page, "Quokka jump beta");
  await deleteSelectedConversation(page);
});

test("Escape closes and restores focus to the shortcut's origin or the Jump to… button", async ({ page }) => {
  await waitForConnected(page);
  const row = workspaceRow(page, "Browser workspace");
  await row.focus();
  await page.keyboard.press("Control+K");
  await expect(jumpInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(row).toBeFocused();

  const button = jumpButton(page);
  await expect(button).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
  await button.click();
  await expect(jumpInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(button).toBeFocused();

  // Keyboard activation of the button.
  await page.keyboard.press("Enter");
  await expect(jumpInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("filters to no matches, selects a workspace and navigates to Jobs", async ({ page }) => {
  await waitForConnected(page);
  await page.keyboard.press("Control+K");
  await page.keyboard.type("zzqxzzqx");
  await expect(jumpDialog(page).getByRole("option")).toHaveCount(0);
  await expect(jumpDialog(page).getByText("No matches", { exact: true }).first()).toBeVisible();
  await expect(jumpDialog(page).getByRole("status")).toHaveText("No matches");
  await expect(jumpInput(page)).not.toHaveAttribute("aria-activedescendant");
  // Enter with nothing to choose leaves the dialog open.
  await page.keyboard.press("Enter");
  await expect(jumpDialog(page)).toBeVisible();

  await jumpInput(page).fill("jobs");
  const jobs = jumpDialog(page).getByRole("group", { name: "Go to" }).getByRole("option", { name: "Jobs", exact: true });
  await expect(jobs).toBeVisible();
  await jobs.hover();
  await expectActive(page, jobs);
  await page.keyboard.press("Enter");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Scheduled jobs" })).toBeVisible();
  await expect(appSection(page, "Jobs")).toHaveAttribute("aria-current", "page");

  await page.keyboard.press("Control+K");
  await page.keyboard.type("Browser workspace");
  const workspace = jumpDialog(page).getByRole("group", { name: "Workspaces" })
    .getByRole("option", { name: "Browser workspace", exact: true });
  await expect(workspace).toHaveAccessibleDescription("");
  await workspace.click();
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();
});

test("search option submits the query to Global Search only when search is enabled", async ({ page }) => {
  await waitForConnected(page);
  await page.keyboard.press("Control+K");
  await page.keyboard.type("fixture query");
  await expect(jumpDialog(page).locator(".jump-option-search")).toHaveCount(0);
  await expect(jumpDialog(page).getByRole("option", { name: /^Search messages for/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await enableSearch(page);
  const queries: unknown[] = [];
  await page.route("**/api/search", async (route) => {
    expect(route.request().method()).toBe("POST");
    queries.push((route.request().postDataJSON() as { query: unknown }).query);
    await route.fulfill({ json: searchResponse() });
  });
  await waitForConnected(page);
  await page.keyboard.press("Control+K");
  await expect(jumpInput(page)).toBeFocused();
  await page.keyboard.type("  fixture query ");
  const searchOption = jumpOption(page, "Search messages for “fixture query”");
  await expect(searchOption).toBeVisible();
  await expect(jumpDialog(page).getByRole("option").last()).toHaveAttribute("id", (await searchOption.getAttribute("id"))!);
  await expect(jumpDialog(page).getByRole("group", { name: "Search" })).toBeVisible();
  await searchOption.click();
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Global Search", exact: true })).toBeVisible();
  await expect(page.getByLabel("Query", { exact: true })).toHaveValue("fixture query");
  await expect(page.getByRole("region", { name: "Search results" }).getByRole("heading", { name: "Jump search result" })).toBeVisible();
  expect(queries).toEqual(["fixture query"]);
});

test("Meta+K opens and the shortcut toggles the dialog closed", async ({ page }) => {
  await waitForConnected(page);
  const row = workspaceRow(page, "Browser workspace");
  await row.focus();
  await page.keyboard.press("Meta+K");
  await expect(jumpInput(page)).toBeFocused();
  await page.keyboard.press("Meta+K");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(row).toBeFocused();
  await page.keyboard.press("Control+K");
  await expect(jumpDialog(page)).toBeVisible();
  await page.keyboard.press("Control+K");
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(row).toBeFocused();
});

test("mobile: Jump to… from the drawer opens a conversation and closes the drawer", async ({ page }) => {
  await waitForConnected(page);
  await createTitledConversation(page, "Wombat jump mobile");
  await page.getByRole("button", { name: "Back to Browser workspace" }).click();
  await expect(page.getByRole("heading", { name: "Start in Browser workspace" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole("button", { name: "Open workspaces and conversations" });
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await jumpButton(page).click();
  await expect(jumpInput(page)).toBeFocused();
  await page.keyboard.type("wombat");
  await jumpOption(page, "Wombat jump mobile").click();
  await expect(jumpDialog(page)).toHaveCount(0);
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expectConversationOpen(page, "Wombat jump mobile");
  await deleteSelectedConversation(page);
});

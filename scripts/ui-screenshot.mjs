#!/usr/bin/env node
// Local (non-CI) visual check: screenshots the UI-refresh reference mockup and the running app at
// desktop (1440x900), laptop (1024x768) and mobile (390x844) into tmp/ui-shots/.
//
// Usage:
//   node scripts/ui-screenshot.mjs [--only mockup|app] [--url <url>] [--path <hash-or-path>]
//                                  [--storage-state <file>] [--wait <ms>]
// App URL defaults to $CHATWCA_UI_URL or http://localhost:5173/ (start it with `npm run dev`).
// Writes mockup-<viewport>.png and app-<viewport>.png; exits 1 only if nothing was captured.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const VIEWPORTS = { desktop: [1440, 900], laptop: [1024, 768], mobile: [390, 844] };
const ROOT = resolve(import.meta.dirname, "..");
const OUT_DIR = resolve(ROOT, "tmp/ui-shots");
const MOCKUP = resolve(ROOT, "docs/mockups/ui-refresh/3-detail-properties.html");

function parseArgs(argv) {
  const opts = { url: process.env.CHATWCA_UI_URL || "http://localhost:5173/", only: null, path: "", storageState: undefined, wait: 500 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--url") opts.url = next();
    else if (arg === "--only") opts.only = next();
    else if (arg === "--path") opts.path = next();
    else if (arg === "--storage-state") opts.storageState = next();
    else if (arg === "--wait") opts.wait = Number(next());
    else if (arg === "-h" || arg === "--help") {
      console.log("Usage: node scripts/ui-screenshot.mjs [--only mockup|app] [--url <url>] [--path <p>] [--storage-state <file>] [--wait <ms>]");
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (opts.only && !["mockup", "app"].includes(opts.only)) throw new Error("--only must be mockup or app");
  if (!Number.isFinite(opts.wait) || opts.wait < 0) throw new Error("--wait must be a non-negative number");
  return opts;
}

function appUrl(base, path) {
  if (!path) return base;
  if (path.startsWith("#")) return base.replace(/#.*$/, "") + path;
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}

async function reachable(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
}

async function capture(browser, name, url, { storageState, wait }) {
  const written = [];
  for (const [viewport, [width, height]] of Object.entries(VIEWPORTS)) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: "dark",
      reducedMotion: "reduce",
      storageState,
    });
    try {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "load", timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(wait);
      const file = resolve(OUT_DIR, `${name}-${viewport}.png`);
      await page.screenshot({ path: file, fullPage: false });
      written.push(file);
      console.log(`wrote ${file}`);
    } catch (err) {
      console.error(`${name}-${viewport}: ${err.message.split("\n")[0]}`);
    } finally {
      await context.close();
    }
  }
  return written;
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exit(2);
}

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch();
const written = [];
try {
  if (opts.only !== "app") written.push(...(await capture(browser, "mockup", pathToFileURL(MOCKUP).href, opts)));
  if (opts.only !== "mockup") {
    const url = appUrl(opts.url, opts.path);
    if (await reachable(url)) written.push(...(await capture(browser, "app", url, opts)));
    else console.error(`App not reachable at ${url} — start it with \`npm run dev\` (or pass --url / CHATWCA_UI_URL). Skipping app screenshots.`);
  }
} finally {
  await browser.close();
}

console.log(`${written.length} screenshot(s) written to ${OUT_DIR}`);
process.exit(written.length ? 0 : 1);

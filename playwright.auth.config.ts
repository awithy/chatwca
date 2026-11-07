import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const controls = process.env.CHATWCA_AUTH_BROWSER_CONTROL_DIR ?? mkdtempSync(path.join(tmpdir(), "chatwca-browser-controls-"));
process.env.CHATWCA_AUTH_BROWSER_CONTROL_DIR = controls;
const port = Number(process.env.CHATWCA_AUTH_BROWSER_TEST_PORT ?? 28788);
export default defineConfig({
  testDir: "tests/browser",
  testMatch: "auth-lifecycle.spec.ts",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  globalSetup: "./tests/browser/auth-global-setup.ts",
  timeout: 60_000,
  use: { baseURL: `http://127.0.0.1:${String(port)}`, trace: "off", screenshot: "only-on-failure" },
});

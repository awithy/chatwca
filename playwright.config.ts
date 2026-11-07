import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const controls = process.env.CHATWCA_BROWSER_CONTROL_DIR ?? mkdtempSync(path.join(tmpdir(), "chatwca-legacy-controls-"));
process.env.CHATWCA_BROWSER_CONTROL_DIR = controls;

const port = Number(process.env.CHATWCA_BROWSER_TEST_PORT ?? 28787);
const authPort = Number(process.env.CHATWCA_AUTH_BROWSER_TEST_PORT ?? 28788);
process.env.CHATWCA_AUTH_BROWSER_CONTROL_DIR ??= mkdtempSync(path.join(tmpdir(), "chatwca-auth-controls-"));

export default defineConfig({
  testDir: "tests/browser",
  outputDir: path.join(controls, "results"),
  globalSetup: "./tests/browser/global-setup.ts",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  webServer: {
    command: `${process.env.CHATWCA_BROWSER_SKIP_WEB_BUILD === "1" ? "" : "npm run build:web && "}tsx tests/browser/fixture-server.ts`,
    url: `http://127.0.0.1:${String(port)}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    { name: "legacy", testIgnore: "auth-lifecycle.spec.ts", use: {
      baseURL: `http://127.0.0.1:${String(port)}`,
      storageState: path.join(controls, "admin-storage.json"),
      trace: "retain-on-failure",
      screenshot: "only-on-failure",
    } },
    { name: "auth", testMatch: "auth-lifecycle.spec.ts", timeout: 60_000,
      outputDir: path.join(controls, "auth-results"), use: {
        baseURL: `http://127.0.0.1:${String(authPort)}`,
        trace: "off", screenshot: "only-on-failure",
      } },
  ],
});

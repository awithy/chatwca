import { test as base } from "@playwright/test";
import { startAuthenticatedBrowserFixture } from "./auth-fixture-server.js";

// Isolate auth/session/throttle state per test, not a reset/bypass endpoint.
// Actual production startup, probes, repositories and transports run each time.
export const test = base.extend<{ authenticatedServer: { readonly workspaceRoot: string; restart(): Promise<void> } }>({
  authenticatedServer: [async ({}, use) => {
    let fixture = await startAuthenticatedBrowserFixture();
    try { await use({ get workspaceRoot() { return fixture.workspaceRoot; }, restart: async () => { await fixture.close(); fixture = await startAuthenticatedBrowserFixture(); } }); }
    finally { await fixture.close(); }
  }, { auto: true }],
});
export { expect } from "@playwright/test";

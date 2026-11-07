import path from "node:path";
import { request, type FullConfig } from "@playwright/test";

/** Legacy UI scenarios begin with a real HTTP Argon2 login, not a fabricated
 * cookie or a deployable login endpoint. Session/CSRF bootstrap stays production. */
export default async function setup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  const controls = process.env.CHATWCA_BROWSER_CONTROL_DIR;
  if (!baseURL || !controls) throw new Error("Disposable browser fixture missing");
  const client = await request.newContext({ baseURL });
  try {
    const response = await client.post("/api/auth/login", { headers: { Origin: baseURL }, data: { username: "admin", password: "test-password" } });
    if (!response.ok()) throw new Error(`Synthetic administrator login failed (${String(response.status())})`);
    await client.storageState({ path: path.join(controls, "admin-storage.json") });
  } finally { await client.dispose(); }
}

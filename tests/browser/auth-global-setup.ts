import { execFileSync } from "node:child_process";

export default function buildPublicAssets(): void {
  // Final snapshot runners may share a coordinated, already-built asset tree.
  if (process.env.CHATWCA_BROWSER_SKIP_WEB_BUILD === "1") return;
  // Rebuild only web output; never clean shared server artifacts.
  execFileSync("npm", ["run", "build:web"], { stdio: "inherit" });
}

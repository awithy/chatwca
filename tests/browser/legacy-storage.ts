import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

interface LegacyFixture {
  readonly root: string;
  readonly dataDir: string;
  readonly pi: string;
  readonly cwd: string;
}

/** Only the disposable fixture advertised by this Playwright run may be mutated. */
function fixture(): LegacyFixture {
  const controls = process.env.CHATWCA_BROWSER_CONTROL_DIR;
  if (!controls) throw new Error("Disposable browser control directory required");
  const metadata = JSON.parse(readFileSync(path.join(controls, "fixture.json"), "utf8")) as LegacyFixture;
  const root = realpathSync(metadata.root);
  if (!root.startsWith("/tmp/chatwca-browser-legacy-") ||
      realpathSync(metadata.dataDir) !== path.join(root, "data")) {
    throw new Error("Refusing to mutate a non-synthetic browser database");
  }
  return metadata;
}

export function retireWorkspacePolicy(name: string): void {
  const metadata = fixture();
  const database = new Database(path.join(metadata.dataDir, "chatwca.sqlite"), { fileMustExist: true });
  try {
    const result = database.prepare("UPDATE workspaces SET network_policy_set_id = ? WHERE name = ?")
      .run("retired-policy", name);
    if (result.changes !== 1) throw new Error("Expected exactly one synthetic workspace");
  } finally {
    database.close();
  }
}

export function moveWorkspaceOutsideApprovedRoots(name: string): void {
  const metadata = fixture();
  const outside = path.join(metadata.root, "unapproved-workspace");
  mkdirSync(outside, { recursive: true });
  const database = new Database(path.join(metadata.dataDir, "chatwca.sqlite"), { fileMustExist: true });
  try {
    const result = database.prepare("UPDATE workspaces SET path = ? WHERE name = ?").run(outside, name);
    if (result.changes !== 1) throw new Error("Expected exactly one synthetic workspace");
  } finally {
    database.close();
  }
}

/** Simulate an orphaned persisted run reference while its real runner remains
 * active/abortable. Never replace the runner, job service or availability check. */
export function orphanGeneratedJobConversation(jobName: string): boolean {
  const metadata = fixture();
  const database = new Database(path.join(metadata.dataDir, "chatwca.sqlite"));
  try {
    const run = database.prepare<[string], { id: string; conversation_id: string | null }>(
      "SELECT r.id, r.conversation_id FROM job_runs r JOIN jobs j ON j.id = r.job_id WHERE j.name = ? AND r.status = 'running'",
    ).get(jobName);
    if (!run?.conversation_id) return false;
    database.prepare("UPDATE job_runs SET conversation_id = ? WHERE id = ?").run(`missing-${run.id}`, run.id);
    return true;
  } finally {
    database.close();
  }
}

export function removeSyntheticWorkspaceDirectory(directory: string): void {
  fixture();
  // Never accept an arbitrary path from metadata or a production environment.
  if (directory !== "/tmp/chatwca-browser-unavailable-project") {
    throw new Error("Refusing to remove a non-synthetic workspace directory");
  }
  rmSync(directory, { recursive: true });
}

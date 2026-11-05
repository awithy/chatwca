import type Database from "better-sqlite3";

export interface MembershipChange {
  readonly workspaceId: string;
}

export type MembershipListener = (change: Readonly<MembershipChange>) => void;
const listenersByConnection = new WeakMap<Database.Database, Set<MembershipListener>>();

/** Mutators own their commit so notifications cannot precede an outer rollback. */
export function requireMembershipCommitBoundary(connection: Database.Database): void {
  if (connection.inTransaction) {
    throw new Error("Membership mutations require a top-level commit boundary");
  }
}

export function subscribeMembershipChanges(connection: Database.Database, listener: MembershipListener): () => void {
  let listeners = listenersByConnection.get(connection);
  if (listeners === undefined) {
    listeners = new Set();
    listenersByConnection.set(connection, listeners);
  }
  // A wrapper makes each subscription independently removable.
  const subscription: MembershipListener = (change) => listener(change);
  listeners.add(subscription);
  return () => { listeners.delete(subscription); };
}

/** Internal post-commit invalidation, also used for workspace deletion/cascades. */
export function notifyMembershipChange(connection: Database.Database, workspaceId: string): void {
  const change = Object.freeze({ workspaceId });
  for (const listener of [...(listenersByConnection.get(connection) ?? [])]) {
    try { listener(change); } catch {
      // A failed delivery must not prevent other subscribers from revoking access.
    }
  }
}

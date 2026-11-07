import { describe, expect, it } from "vitest";
import { authorMetadata, resolveMessageAuthors, AUTHOR_CUSTOM_TYPE } from "../../src/server/message-attribution.js";
const alice = { kind: "user" as const, userId: "alice", username: "Alice" };
const message = { type: "message", id: "1234abcd", message: { role: "user", content: "same" } };
const metadata = (data: unknown) => ({ type: "custom", customType: AUTHOR_CUSTOM_TYPE, data });
describe("exact-ID native author metadata", () => {
  it("resolves only validated native custom entries targeting actual user IDs", () => {
    const data = authorMetadata("00000000-0000-4000-8000-000000000001", message.id, alice);
    expect(resolveMessageAuthors([message, metadata(data)]).get(message.id)?.author).toEqual(alice);
    expect(resolveMessageAuthors([metadata(data)]).size).toBe(0);
    expect(resolveMessageAuthors([{ ...message, message: { role: "assistant" } }, metadata(data)]).size).toBe(0);
  });
  it("ignores custom_message/future namespaces and invalidates duplicate native message IDs and reused submission IDs", () => {
    const data = authorMetadata("00000000-0000-4000-8000-000000000001", message.id, alice);
    expect(resolveMessageAuthors([message, { type: "custom_message", customType: AUTHOR_CUSTOM_TYPE, data }]).size).toBe(0);
    expect(resolveMessageAuthors([message, { type: "custom", customType: "chatwca.message-author.v2", data }]).size).toBe(0);
    expect(resolveMessageAuthors([message, { ...message }, metadata(data)]).size).toBe(0);
    const other = { ...message, id: "5678abcd" };
    expect(resolveMessageAuthors([message, other, metadata(data), metadata({ ...data, targetEntryId: other.id })]).size).toBe(0);
    expect(resolveMessageAuthors([message]).size).toBe(0); // truncated crash gap / CLI
  });
  it.each(["version", "extra", "author", "duplicate", "conflict"])("fails closed for %s without borrowing neighboring authors", (kind) => {
    const data = authorMetadata("00000000-0000-4000-8000-000000000001", message.id, alice);
    const invalid = kind === "version" ? { ...data, version: 2 } : kind === "extra" ? { ...data, secret: "no" } : kind === "author" ? { ...data, author: { ...alice, role: "admin" } } : data;
    const entries = [message, metadata(invalid)];
    if (kind === "duplicate" || kind === "conflict") entries.push(metadata({ ...data, ...(kind === "conflict" ? { author: { kind: "unknown" } } : {}) }));
    expect(resolveMessageAuthors(entries).has(message.id)).toBe(false);
  });
});

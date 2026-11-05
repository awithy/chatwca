import { describe, expect, it, vi } from "vitest";
import { captureSearchScope } from "../../src/server/search/access-scope.js";

describe("parent-only search policy capture", () => {
  it("retains the trusted-parent API, and distinguishes an empty scope from global", () => {
    expect(captureSearchScope(undefined)).toBeUndefined();
    const scope = captureSearchScope({ workspaceIds: [], recheck: () => {} });
    expect(scope?.workspaceIds).toEqual([]);
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.isFrozen(scope?.workspaceIds)).toBe(true);
  });

  it.each([null, {}, { workspaceIds: ["one"] }, { workspaceIds: "one", recheck() {} },
    { workspaceIds: ["one", "one"], recheck() {} }, { workspaceIds: ["one\n"], recheck() {} },
    { workspaceIds: ["../two"], recheck() {} }, { workspaceIds: [42], recheck() {} }])("rejects malformed scopes (%#)", (input) => {
    expect(() => captureSearchScope(input as never)).toThrow("search_scope_unavailable");
  });

  it("captures caller-owned arrays and the callback before waits, not future mutations", () => {
    const original = vi.fn();
    const input = { workspaceIds: ["one"], recheck: original };
    const captured = captureSearchScope(input)!;
    input.workspaceIds.push("two"); input.recheck = vi.fn();
    captured.recheck();
    expect(captured.workspaceIds).toEqual(["one"]);
    expect(original).toHaveBeenCalledTimes(2);
    expect(input.recheck).not.toHaveBeenCalled();
  });

  it("does not expose private authorization exceptions", () => {
    expect(() => captureSearchScope({ workspaceIds: ["one"], recheck: () => { throw new Error("private auth diagnostic"); } }))
      .toThrow("search_scope_unavailable");
  });
});

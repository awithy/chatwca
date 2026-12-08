import { describe, expect, it } from "vitest";

import { authorHueKey, hues, initials, stableHue } from "../../src/web/src/components/ui/hues.js";

const FIXED: Record<string, string> = { "": "#4cc38a", "user:alice": "#7c8cff", "workspace-1": "#f0b45a" };

describe("stableHue", () => {
  it("is stable with known values", () => {
    expect(stableHue("user:alice")).toBe(stableHue("user:alice"));
    expect(stableHue("")).toBe(FIXED[""]);
    expect(stableHue("user:alice")).toBe(FIXED["user:alice"]);
    expect(stableHue("workspace-1")).toBe(FIXED["workspace-1"]);
  });
  it("never returns red and spreads over several hues", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const hue = stableHue(`key-${i}`);
      expect(hue).not.toBe("#f2777a");
      expect(hues).toContain(hue);
      seen.add(hue);
    }
    expect(seen.size).toBe(hues.length);
  });
});

describe("authorHueKey", () => {
  it("keys on ids, not names", () => {
    expect(authorHueKey({ kind: "user", userId: "u1", username: "alice" })).toBe("user:u1");
    expect(authorHueKey({ kind: "job", jobId: "j1", jobName: "Nightly" })).toBe("job:j1");
    expect(authorHueKey({ kind: "unknown" })).toBe("unknown");
    expect(authorHueKey(undefined)).toBe("unknown");
  });
});

describe("initials", () => {
  it("uppercases the first character", () => {
    expect(initials("alice")).toBe("A");
    expect(initials("  bob")).toBe("B");
    expect(initials("e\u0301mile")).toBe("É"); // NFC composes the accent
    expect(initials("\u00e9mile")).toBe("É");
    expect(initials("")).toBe("?");
    expect(initials("   ")).toBe("?");
  });
});

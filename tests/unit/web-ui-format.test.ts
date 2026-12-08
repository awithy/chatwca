import { describe, expect, it } from "vitest";

import {
  formatClock, formatCost, formatElapsed, formatRelativeTime, formatTokens,
} from "../../src/web/src/components/ui/format.js";

describe("formatTokens", () => {
  it.each([
    [0, "0"], [999, "999"], [1_000, "1.0k"], [1_234, "1.2k"], [9_999, "10.0k"], [12_345, "12k"],
    [999_499, "999k"], [1_234_567, "1.2M"], [12_345_678, "12M"],
  ])("%d → %s", (count, expected) => expect(formatTokens(count)).toBe(expected));
});

describe("formatCost", () => {
  it.each([
    [0, "$0"], [0.0159, "$0.0159"], [0.00001, "$0.0000"], [0.99994, "$0.9999"], [1, "$1.00"], [12.345, "$12.35"],
  ])("%d → %s", (usd, expected) => expect(formatCost(usd)).toBe(expected));
});

describe("formatRelativeTime", () => {
  const tz = "UTC";
  const now = Date.UTC(2026, 11, 8, 12, 0); // Tue Dec 8 2026
  const ago = (ms: number) => formatRelativeTime(now - ms, now, tz);
  const min = 60_000, hour = 60 * min, day = 24 * hour;

  it("uses now under a minute and for future timestamps", () => {
    expect(ago(0)).toBe("now");
    expect(ago(min - 1)).toBe("now");
    expect(ago(-5 * hour)).toBe("now");
  });
  it("uses minutes and hours", () => {
    expect(ago(min)).toBe("1m");
    expect(ago(5 * min)).toBe("5m");
    expect(ago(hour - 1)).toBe("59m");
    expect(ago(hour)).toBe("1h");
    expect(ago(2 * hour)).toBe("2h");
    expect(ago(day - 1)).toBe("23h");
  });
  it("uses weekday under a week", () => {
    expect(ago(day)).toBe("Mon");
    expect(ago(7 * day - 1)).toBe("Tue");
  });
  it("uses month and day, adding the year when it differs", () => {
    expect(ago(7 * day)).toBe("Dec 1");
    expect(formatRelativeTime(Date.UTC(2026, 0, 3), now, tz)).toBe("Jan 3");
    expect(formatRelativeTime(Date.UTC(2025, 11, 8), now, tz)).toBe("Dec 8, 2025");
  });
  it("respects the time zone", () => {
    const ts = Date.UTC(2026, 10, 1, 2, 0);
    expect(formatRelativeTime(ts, now, "UTC")).toBe("Nov 1");
    expect(formatRelativeTime(ts, now, "America/Los_Angeles")).toBe("Oct 31");
  });
});

describe("formatClock", () => {
  it("formats 24h HH:MM", () => {
    expect(formatClock(Date.UTC(2026, 11, 8, 9, 41), "UTC")).toBe("09:41");
    expect(formatClock(Date.UTC(2026, 11, 8, 0, 5), "UTC")).toBe("00:05");
    expect(formatClock(Date.UTC(2026, 11, 8, 23, 59), "UTC")).toBe("23:59");
    expect(formatClock(Date.UTC(2026, 11, 8, 9, 41), "Asia/Tokyo")).toBe("18:41");
  });
});

describe("formatElapsed", () => {
  it.each([
    [-5, "0s"], [0, "0s"], [999, "0s"], [41_000, "41s"], [59_999, "59s"], [60_000, "1m 00s"],
    [125_000, "2m 05s"], [3_599_999, "59m 59s"], [3_600_000, "1h 00m"], [3_780_000, "1h 03m"],
    [90_000_000, "25h 00m"],
  ])("%d → %s", (ms, expected) => expect(formatElapsed(ms)).toBe(expected));
});

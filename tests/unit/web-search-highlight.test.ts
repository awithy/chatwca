import { describe, expect, it } from "vitest";

import { highlightParts } from "../../src/web/src/components/jump-items.js";
import { searchTermRanges, searchTerms } from "../../src/web/src/components/search-highlight.js";

function marked(text: string, query: string): string {
  return highlightParts(text, searchTermRanges(text, query)).map((part) => part.match ? `[${part.text}]` : part.text).join("");
}

describe("searchTerms", () => {
  it("splits letter/digit runs, ignores quotes and operators, and dedupes case-insensitively", () => {
    expect(searchTerms('"deploy" AND -Deploy OR (build|v2)')).toEqual(["deploy", "and", "or", "build", "v2"]);
  });

  it("drops one-character terms unless the query is a single term", () => {
    expect(searchTerms("a")).toEqual(["a"]);
    expect(searchTerms("a cat b")).toEqual(["cat"]);
    expect(searchTerms("a b")).toEqual([]);
  });
});

describe("searchTermRanges", () => {
  it("marks every occurrence of several terms, sorted", () => {
    expect(searchTermRanges("cat dog cat", "dog cat")).toEqual([[0, 3], [4, 7], [8, 11]]);
    expect(marked("The cat saw a dog and another cat.", "dog cat")).toBe("The [cat] saw a [dog] and another [cat].");
  });

  it("merges overlapping and adjacent ranges", () => {
    expect(searchTermRanges("foobar", "foo oba bar")).toEqual([[0, 6]]);
    expect(searchTermRanges("aaaa", "aa")).toEqual([[0, 4]]);
    expect(searchTermRanges("foobar baz", "foo bar")).toEqual([[0, 6]]);
  });

  it("is case-insensitive in both directions", () => {
    expect(marked("Search SEARCH search", "sEaRcH")).toBe("[Search] [SEARCH] [search]");
  });

  it("ignores punctuation in the query and matches around punctuation in the text", () => {
    expect(marked("Run `npm test`, then deploy!", '"npm" + deploy?')).toBe("Run `[npm] test`, then [deploy]!");
  });

  it("indexes the original text when lower-casing changes length", () => {
    // "İ".toLowerCase() is two code units; ranges must still point at the original string.
    const text = "İİ İstanbul trip";
    expect(searchTermRanges(text, "istanbul")).toEqual([[3, 11]]);
    expect(marked(text, "trip")).toBe("İİ İstanbul [trip]");
    expect(marked(text, "İSTANBUL")).toBe("İİ [İstanbul] trip");
    expect(marked("Ünïcödé ÄRGER", "ärger ünïcödé")).toBe("[Ünïcödé] [ÄRGER]");
  });

  it("handles astral characters without splitting surrogate pairs", () => {
    expect(marked("🙂 smile 🙂", "smile")).toBe("🙂 [smile] 🙂");
    expect(marked("𝐀bc", "𝐀bc")).toBe("[𝐀bc]");
  });

  it("returns no ranges without a match or a query", () => {
    expect(searchTermRanges("nothing here", "absent")).toEqual([]);
    expect(searchTermRanges("nothing here", "")).toEqual([]);
    expect(searchTermRanges("nothing here", '  "" -- ')).toEqual([]);
    expect(searchTermRanges("", "query")).toEqual([]);
  });
});

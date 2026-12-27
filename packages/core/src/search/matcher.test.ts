import { expect, it } from "vite-plus/test";

import type { LanguageReading } from "./language-reading.ts";
import { textMatcher, textPreparer } from "./matcher.ts";

/** A language that reads "4" as "four". */
const numerals: LanguageReading = {
  matcher: (query) =>
    /^[a-z]{2,}$/u.test(query)
      ? (letters) => letters.replaceAll("4", "four").includes(query)
      : null,
};

const rank = (query: string, ...texts: string[]) =>
  textMatcher(query, [numerals])(textPreparer()(texts));

it("matches literal text regardless of width, case, and accents at rank 1", () => {
  expect(rank("ｆｌｙ", "Fly and Fly")).toBe(1);
  expect(rank("beyonce", "Beyoncé")).toBe(1);
  expect(rank("Beyoncé", "BEYONCE")).toBe(1);
});

it("ranks punctuation-insensitive matches (rank 2) below literal matches (rank 1)", () => {
  expect(rank("snow flakes", "Snow-Flakes")).toBe(2);
  expect(rank("acdc", "AC/DC")).toBe(2);
  expect(rank("ac/", "AC/DC")).toBe(1);
  // Punctuation-only or single-letter stripped queries do not match at rank 2.
  expect(rank("!?", "Hello")).toBe(0);
  expect(rank("a!", "Banana")).toBe(0);
});

it("matches a multi-word query spanning separate fields of one item", () => {
  expect(rank("song alice", "Song", "Alice")).toBe(1);
  expect(rank("songalice", "Song", "Alice")).toBe(0);
});

it("matches individual words in any order at rank 3, below full-phrase matches", () => {
  expect(rank("alice song", "Song", "Alice")).toBe(3);
  expect(rank("song roads", "Song", "Alice", "Roads")).toBe(3);
  expect(rank("alice - song", "Song", "Alice")).toBe(3);
  expect(rank("acdc back", "Back in Black", "AC/DC")).toBe(3);
  expect(rank("alice missing", "Song", "Alice")).toBe(0);
  expect(rank("- !", "Song")).toBe(0);
  // Spaced-script words must match at a word start; unspaced scripts match anywhere.
  expect(rank("alice 7", "Song 17", "Alice")).toBe(0);
  expect(rank("alice so", "Song 17", "Alice")).toBe(3);
  expect(rank("alice ドル", "アイドル", "Alice")).toBe(3);
  // If any word matches only by reading, the overall rank drops to 4.
  expect(rank("alice four", "4 Seasons", "Alice")).toBe(4);
});

it("applies language reading matchers and ranks reading matches at rank 4", () => {
  expect(rank("fourseasons", "4 Seasons")).toBe(4);
  expect(rank("four", "4 Seasons", "Four")).toBe(1);
  expect(rank("four4", "4 4")).toBe(0);
  expect(textMatcher("four", [])(textPreparer()(["4"]))).toBe(0);
});

it("reuses prepared SearchTexts across multiple queries and deduplicates shared strings", () => {
  const prepare = textPreparer();
  const [first, second] = [prepare(["Snow-Flakes", "Alice"]), prepare(["4 Seasons", "Alice"])];
  expect(first.each[1]).toBe(second.each[1]);
  const ranks = (query: string) => [first, second].map(textMatcher(query, [numerals]));
  expect(ranks("alice")).toEqual([1, 1]);
  expect(ranks("snow flakes")).toEqual([2, 0]);
  expect(ranks("fourseasons")).toEqual([0, 4]);
});

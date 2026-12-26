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

it("matches what is written like the query, whatever its width, case and accents", () => {
  expect(rank("ｆｌｙ", "Fly and Fly")).toBe(1);
  expect(rank("beyonce", "Beyoncé")).toBe(1);
  expect(rank("Beyoncé", "BEYONCE")).toBe(1);
});

it("ranks a match but for spaces and punctuation below one as written", () => {
  expect(rank("snow flakes", "Snow-Flakes")).toBe(2);
  expect(rank("acdc", "AC/DC")).toBe(2);
  expect(rank("ac/", "AC/DC")).toBe(1);
  // Nothing is left of these without the punctuation.
  expect(rank("!?", "Hello")).toBe(0);
  expect(rank("a!", "Banana")).toBe(0);
});

it("matches a query across the texts of one item", () => {
  expect(rank("song alice", "Song", "Alice")).toBe(1);
  expect(rank("songalice", "Song", "Alice")).toBe(0);
});

it("asks the languages whose reading the query may be, and ranks their matches last", () => {
  expect(rank("fourseasons", "4 Seasons")).toBe(3);
  expect(rank("four", "4 Seasons", "Four")).toBe(1);
  expect(rank("four4", "4 4")).toBe(0);
  expect(textMatcher("four", [])(textPreparer()(["4"]))).toBe(0);
});

it("takes the same prepared texts for one query after another", () => {
  const prepare = textPreparer();
  const [first, second] = [prepare(["Snow-Flakes", "Alice"]), prepare(["4 Seasons", "Alice"])];
  expect(first.each[1]).toBe(second.each[1]);
  const ranks = (query: string) => [first, second].map(textMatcher(query, [numerals]));
  expect(ranks("alice")).toEqual([1, 1]);
  expect(ranks("snow flakes")).toEqual([2, 0]);
  expect(ranks("fourseasons")).toEqual([0, 3]);
});

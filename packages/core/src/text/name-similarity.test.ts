import { expect, it } from "vite-plus/test";

import { sortByNameSimilarity } from "./name-similarity.ts";

const titles = (items: readonly { title: string }[]) => items.map(({ title }) => title);

it("puts the same name first, then prefixes either way, then containment, then the rest", () => {
  const candidates = [
    { title: "Zebra" },
    { title: "The Band of Gold" },
    { title: "Band of Gold (Deluxe Edition)" },
    { title: "Band" },
    { title: "ＢＡＮＤ　ＯＦ　ＧＯＬＤ" },
    { title: "Bond of Gold" },
  ];
  expect(
    titles(
      sortByNameSimilarity(
        {
          title: "Band of Gold",
        },
        candidates,
      ),
    ),
  ).toEqual([
    "ＢＡＮＤ　ＯＦ　ＧＯＬＤ",
    "Band of Gold (Deluxe Edition)",
    "Band",
    "The Band of Gold",
    "Bond of Gold",
    "Zebra",
  ]);
});

it("ignores kana, spacing and punctuation, and matches aliases on both sides", () => {
  const candidates = [
    { title: "Other" },
    { title: "Somebody", aliases: ["さくら"] },
    { title: "サクラ・バンド" },
  ];
  expect(
    titles(
      sortByNameSimilarity(
        {
          title: "Sakura",
          aliases: ["サクラ"],
        },
        candidates,
      ),
    ),
  ).toEqual(["Somebody", "サクラ・バンド", "Other"]);
});

it("keeps alphabetical order among names equally far, and copes with names of symbols only", () => {
  const candidates = [{ title: "b" }, { title: "a" }, { title: "!!!" }];
  expect(titles(sortByNameSimilarity({ title: "!!!" }, candidates))).toEqual(["!!!", "a", "b"]);
});

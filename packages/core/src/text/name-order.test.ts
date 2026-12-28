import { expect, it } from "vite-plus/test";

import { compareNames, nameSortKey } from "./name-order.ts";

it("orders names regardless of width, case and kana, with numbers by value", () => {
  const names = ["Track 10", "track 9", "ｚｅｂｒａ", "Abba", "ばんど", "バンダ", "Track 9b"];
  expect(names.toSorted(compareNames)).toEqual([
    "Abba",
    "track 9",
    "Track 9b",
    "Track 10",
    "ｚｅｂｒａ",
    "バンダ",
    "ばんど",
  ]);
  expect(compareNames("ＢＡＮＤ", "band")).toBe(0);
});

it("makes keys that sort as the names do", () => {
  const parts = [
    "a",
    "ab",
    "b",
    "バンド",
    "ばんど",
    "曲",
    " ",
    "1",
    "01",
    "2",
    "10",
    "9",
    "-",
    "Ａ",
    "é",
    "",
  ];
  const names = parts.flatMap((first) =>
    parts.flatMap((second) => ["", "3", "x"].map((third) => first + second + third)),
  );
  // Both orders are total, so where neighbors agree, all pairs do.
  const sorted = names.toSorted(compareNames).map((name) => ({ name, key: nameSortKey(name) }));
  for (const [index, right] of sorted.entries()) {
    const left = sorted[index - 1];
    if (!left) {
      continue;
    }
    const byKey = left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
    if (byKey !== Math.sign(compareNames(left.name, right.name))) {
      throw new Error(`${left.name} and ${right.name} sort differently by key`);
    }
  }
});

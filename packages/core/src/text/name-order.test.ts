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
  const order = (value: number) => Math.sign(value);
  for (const left of names) {
    const key = nameSortKey(left);
    for (const right of names) {
      const other = nameSortKey(right);
      const byKey = key < other ? -1 : key > other ? 1 : 0;
      if (byKey !== order(compareNames(left, right))) {
        throw new Error(`${left} and ${right} sort differently by key`);
      }
    }
  }
});

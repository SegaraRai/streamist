import { expect, it } from "vite-plus/test";

import { compareNames } from "./name-order.ts";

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

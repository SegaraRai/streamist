import { expect, it } from "vite-plus/test";

import { chainDiscNumbers, discRenumbering, mergeDiscs } from "./album-discs.ts";

const disc = (discNumber: number, title: string | null, catalog: string | null = null) => ({
  discNumber,
  title,
  catalog,
});

it("moves the title and catalog number of a disc to its new number", () => {
  expect(
    mergeDiscs([disc(1, "Main", "ABC-1")], [disc(1, "Bonus", "ABC-2")], [{ from: 1, to: 2 }]),
  ).toEqual({
    discs: [disc(1, "Main", "ABC-1"), disc(2, "Bonus", "ABC-2")],
    lost: [],
  });
});

it("fills missing fields on matching discs and reports dropped conflicting metadata", () => {
  expect(mergeDiscs([disc(1, "Main")], [disc(1, "Other", "ABC-1")], [])).toEqual({
    discs: [disc(1, "Main", "ABC-1")],
    lost: [disc(1, "Other")],
  });
  expect(mergeDiscs([disc(1, "Main", "ABC-1")], [disc(1, "Main", "ABC-1")], []).lost).toEqual([]);
});

it("handles swapped disc numbers and merges discs mapped to the same target number", () => {
  const merged = [disc(1, "One"), disc(2, "Two", "ABC-2")];
  expect(
    mergeDiscs([], merged, [
      { from: 1, to: 2 },
      { from: 2, to: 1 },
    ]).discs,
  ).toEqual([disc(1, "Two", "ABC-2"), disc(2, "One")]);
  expect(mergeDiscs([], merged, [{ from: 2, to: 1 }])).toEqual({
    discs: [disc(1, "One", "ABC-2")],
    lost: [disc(1, "Two")],
  });
});

it("combines the remappings of successive merges", () => {
  const first = [
    { from: 1, to: 2 },
    { from: 2, to: 1 },
  ];
  const next = [
    { from: 2, to: 5 },
    { from: 3, to: 4 },
  ];
  const [once, twice, chained] = [first, next, chainDiscNumbers(first, next)].map(discRenumbering);
  expect([1, 2, 3, 4].map(chained!)).toEqual([5, 1, 4, 4]);
  expect([1, 2, 3, 4].map(chained!)).toEqual([1, 2, 3, 4].map(once!).map(twice!));
});

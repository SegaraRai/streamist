import type { Track } from "@streamist/client";
import { expect, it } from "vite-plus/test";

import { discDrafts, discPayload, suggestedDiscNumbers, type ListedDisc } from "./album-discs.ts";

const disc = (
  discNumber: number,
  trackNumbers: number[],
  catalog: string | null = null,
): ListedDisc => ({
  discNumber,
  title: null,
  catalog,
  tracks: trackNumbers.map((trackNumber) => ({ trackNumber }) as Track),
});
const suggested = (source: ListedDisc[], target: ListedDisc[]) =>
  suggestedDiscNumbers(source, target).map(({ from, to }) => [from, to]);

it("appends source discs after the target's last disc when disc contents conflict", () => {
  expect(suggested([disc(1, [1, 2])], [disc(1, [1, 2, 3])])).toEqual([[1, 2]]);
  expect(suggested([disc(1, [1]), disc(3, [1])], [disc(1, [1]), disc(2, [1])])).toEqual([
    [1, 3],
    [3, 4],
  ]);
  expect(suggested([disc(1, [4], "ABC-2")], [disc(1, [1], "ABC-1")])).toEqual([[1, 2]]);
});

it("preserves disc numbers that are unused or have non-overlapping track numbers", () => {
  expect(suggested([disc(2, [1])], [disc(1, [1])])).toEqual([[2, 2]]);
  expect(suggested([disc(1, [3, 4])], [disc(1, [1, 2], "ABC-1")])).toEqual([[1, 1]]);
  // Unnumbered tracks do not cause a track-number conflict.
  expect(suggested([disc(1, [0])], [disc(1, [0])])).toEqual([[1, 1]]);
});

it("saves only discs with a title or a catalog number", () => {
  const saved = [{ discNumber: 2, title: "Bonus", catalog: null }];
  expect(discPayload(discDrafts(saved))).toEqual(saved);
  expect(
    discPayload({
      10: { title: "", catalog: " ABC-3 " },
      2: { title: " ", catalog: "" },
      1: { title: "Main", catalog: "" },
    }),
  ).toEqual([
    { discNumber: 1, title: "Main", catalog: null },
    { discNumber: 10, title: null, catalog: "ABC-3" },
  ]);
});

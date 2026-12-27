import { expect, it } from "vite-plus/test";

import { numberAudioFiles } from "./file-numbers.ts";

const numbers = (...filenames: string[]) =>
  numberAudioFiles(filenames).map(({ discNumber, trackNumber }) => [discNumber, trackNumber]);

it("infers disc and track numbers from leading filename prefixes", () => {
  expect(numbers("02 Song.flac", "01 Song.flac", "10.flac")).toEqual([
    [1, 2],
    [1, 1],
    [1, 10],
  ]);
  expect(numbers("1-01 Song.flac", "2-01 Song.flac")).toEqual([
    [1, 1],
    [2, 1],
  ]);
});

it("falls back to natural filename order when numbers are missing or duplicated", () => {
  expect(numbers("b.flac", "99 Balloons.flac", "a10.flac", "a9.flac")).toEqual([
    [1, 4],
    [1, 1],
    [1, 3],
    [1, 2],
  ]);
  expect(numbers("1 b.flac", "1 a.flac")).toEqual([
    [1, 2],
    [1, 1],
  ]);
  expect(numbers("1999.flac", "2000.flac")).toEqual([
    [1, 1],
    [1, 2],
  ]);
});

it("numbers a single file only when its prefix has a leading zero", () => {
  expect(numbers("take.flac")).toEqual([[1, 0]]);
  expect(numbers("99 Balloons.flac")).toEqual([[1, 0]]);
  expect(numbers("07 Song.flac")).toEqual([[1, 7]]);
});

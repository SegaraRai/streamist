import { expect, it } from "vite-plus/test";

import { shuffledBySeed } from "./shuffle.ts";

const ids = Array.from({ length: 200 }, (_, index) => `album-${String(index)}`);

it("depends only on the seed and the IDs", () => {
  const shuffled = shuffledBySeed(ids, "2026-12-30:a");
  expect(shuffledBySeed(ids.toReversed(), "2026-12-30:a")).toEqual(shuffled);
  expect(shuffled.toSorted()).toEqual(ids.toSorted());
  const without = ids.filter((id) => id !== shuffled[3]);
  expect(shuffledBySeed(without, "2026-12-30:a")).toEqual(shuffled.toSpliced(3, 1));
});

it("brings most IDs to the front within a season of days", () => {
  const seen = new Set(
    Array.from({ length: 90 }, (_, day) =>
      shuffledBySeed(ids, `day-${String(day)}:a`).slice(0, 12),
    ).flat(),
  );
  expect(seen.size).toBeGreaterThan(190);
  expect(shuffledBySeed(ids, "day-1:a").slice(0, 12)).not.toEqual(
    shuffledBySeed(ids, "day-1:b").slice(0, 12),
  );
});

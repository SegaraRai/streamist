import { expect, it } from "vite-plus/test";

import { readinessInterval } from "./readiness-interval.ts";

it("polls frequently while offline to detect reconnection quickly", () => {
  expect(readinessInterval({ online: false, waiting: true, refusals: 0 })).toBe(5_000);
  expect(readinessInterval({ online: true, waiting: true, refusals: 0 })).toBe(15_000);
  expect(readinessInterval({ online: true, waiting: false, refusals: 0 })).toBe(60_000);
});

it("backs off exponentially when the server returns errors", () => {
  const after = (refusals: number) => readinessInterval({ online: false, waiting: true, refusals });
  expect([1, 2, 3].map(after)).toEqual([30_000, 60_000, 120_000]);
  expect(after(20)).toBe(300_000);
});

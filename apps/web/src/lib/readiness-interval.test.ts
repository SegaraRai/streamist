import { expect, it } from "vite-plus/test";

import { readinessInterval } from "./readiness-interval.ts";

it("asks often while offline, so that a returning connection is noticed soon", () => {
  expect(readinessInterval({ online: false, waiting: true, refusals: 0 })).toBe(5_000);
  expect(readinessInterval({ online: true, waiting: true, refusals: 0 })).toBe(15_000);
  expect(readinessInterval({ online: true, waiting: false, refusals: 0 })).toBe(60_000);
});

it("backs off from a server that answers with errors", () => {
  const after = (refusals: number) => readinessInterval({ online: false, waiting: true, refusals });
  expect([1, 2, 3].map(after)).toEqual([30_000, 60_000, 120_000]);
  expect(after(20)).toBe(300_000);
});

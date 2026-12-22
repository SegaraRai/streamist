import { expect, it } from "vite-plus/test";

import { nextProgress } from "./offline-progress.ts";

it("counts a batch that grows while it runs, and ends with it", () => {
  const start = nextProgress(null, 3);
  expect(start).toEqual({ done: 0, total: 3 });
  const one = nextProgress(start, 2);
  expect(one).toEqual({ done: 1, total: 3 });
  const more = nextProgress(one, 6);
  expect(more).toEqual({ done: 1, total: 7 });
  expect(nextProgress(more, 0)).toBeNull();
  expect(nextProgress(null, 1)).toEqual({ done: 0, total: 1 });
});

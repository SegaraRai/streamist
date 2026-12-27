import { expect, it } from "vite-plus/test";

import { prefetchCount } from "./prefetch.ts";

it("prefetches fewer tracks on metered or unknown connections", () => {
  expect(prefetchCount({})).toBe(3);
  expect(prefetchCount({ connection: {} })).toBe(3);
  expect(prefetchCount({ connection: { type: "wifi" } })).toBe(3);
  expect(prefetchCount({ connection: { type: "cellular" } })).toBe(1);
  expect(prefetchCount({ connection: { type: "unknown" } })).toBe(1);
});

import { expect, it } from "vite-plus/test";

import { prefetchCount } from "./prefetch.ts";

it("fetches fewer tracks ahead where data may be paid for", () => {
  expect(prefetchCount({})).toBe(3);
  expect(prefetchCount({ connection: {} })).toBe(3);
  expect(prefetchCount({ connection: { type: "wifi" } })).toBe(3);
  expect(prefetchCount({ connection: { type: "cellular" } })).toBe(1);
  expect(prefetchCount({ connection: { type: "unknown" } })).toBe(1);
});

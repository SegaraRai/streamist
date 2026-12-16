import { expect, it } from "vite-plus/test";

import { currentSessionFirst } from "./session-order.ts";

it("puts the caller's own session first, then the most recently used", () => {
  const sessions = [
    { token_hash: "a", last_seen_at: 3 },
    { token_hash: "mine", last_seen_at: 1 },
    { token_hash: "b", last_seen_at: 5 },
  ];
  expect(sessions.toSorted(currentSessionFirst("mine")).map((s) => s.token_hash)).toEqual([
    "mine",
    "b",
    "a",
  ]);
  expect(sessions.toSorted(currentSessionFirst(null)).map((s) => s.token_hash)).toEqual([
    "b",
    "a",
    "mine",
  ]);
});

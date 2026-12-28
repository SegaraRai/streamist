import { expect, it } from "vite-plus/test";

import { currentSessionFirst } from "./session-order.ts";

it("puts the caller's own session first, then the most recently used", () => {
  const sessions = [
    { id: "a", last_seen_at: 3 },
    { id: "mine", last_seen_at: 1 },
    { id: "b", last_seen_at: 5 },
  ];
  expect(sessions.toSorted(currentSessionFirst("session:mine")).map((s) => s.id)).toEqual([
    "mine",
    "b",
    "a",
  ]);
  expect(sessions.toSorted(currentSessionFirst("grant:mine")).map((s) => s.id)).toEqual([
    "b",
    "a",
    "mine",
  ]);
});

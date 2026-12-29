import { expect, it } from "vite-plus/test";

import { currentGrantFirst, currentSessionFirst } from "./signin-order.ts";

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

it("puts the calling app's own grant first, then the most recently used", () => {
  const grants = [
    { id: "a", last_used_at: 5 },
    { id: "b", last_used_at: 3 },
    { id: "mine", last_used_at: 1 },
  ];
  expect(grants.toSorted(currentGrantFirst("grant:mine")).map((grant) => grant.id)).toEqual([
    "mine",
    "a",
    "b",
  ]);
  // No app is the caller's own while a browser asks.
  expect(grants.toSorted(currentGrantFirst("session:mine")).map((grant) => grant.id)).toEqual([
    "a",
    "b",
    "mine",
  ]);
});

import { describe, expect, it } from "vite-plus/test";

import { assertUniqueOrder, InvalidOrderError, reorder } from "./ordering.ts";

describe("ordered relationships", () => {
  it("moves an item before an anchor without changing membership", () => {
    expect(
      reorder(["track-a", "track-b", "track-c"], {
        itemId: "track-c",
        beforeId: "track-a",
      }),
    ).toEqual(["track-c", "track-a", "track-b"]);
  });

  it("moves an item after an anchor", () => {
    expect(reorder(["a", "b", "c", "d"], { itemId: "a", afterId: "c" })).toEqual([
      "b",
      "c",
      "a",
      "d",
    ]);
  });

  it("appends when no anchor is supplied", () => {
    expect(reorder(["a", "b", "c"], { itemId: "a" })).toEqual(["b", "c", "a"]);
  });

  it("treats moving relative to itself as an idempotent no-op", () => {
    expect(reorder(["a", "b"], { itemId: "a", beforeId: "a" })).toEqual(["a", "b"]);
  });

  it("rejects ambiguous or corrupt orders", () => {
    expect(() =>
      reorder(["a", "b"], {
        itemId: "a",
        beforeId: "b",
        afterId: "b",
      }),
    ).toThrow(InvalidOrderError);
    expect(() => assertUniqueOrder(["a", "a"])).toThrow(InvalidOrderError);
    expect(() => reorder(["a"], { itemId: "missing" })).toThrow(InvalidOrderError);
  });
});

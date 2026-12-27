import { describe, expect, it } from "vite-plus/test";

import { queueNeighbors } from "./queue-neighbors.ts";

const queue = ["a", "b", "c"];

describe("queue neighbors", () => {
  it("returns adjacent previous and next entries", () => {
    expect(queueNeighbors(queue, 1, ["c"])).toEqual({ previous: "a", next: "c" });
  });

  it("returns null previous at the first entry", () => {
    expect(queueNeighbors(queue, 0, ["b", "c"]).previous).toBeNull();
  });

  it("returns null next after the last entry unless repeat projects a new cycle", () => {
    expect(queueNeighbors(queue, 2, []).next).toBeNull();
    expect(queueNeighbors(queue, 2, ["a", "b"]).next).toBe("a");
    expect(queueNeighbors(queue, 2, ["b", "a"]).next).toBe("b");
  });

  it("returns nulls when there is no current entry", () => {
    expect(queueNeighbors(queue, -1, ["c"])).toEqual({ previous: null, next: null });
  });
});

import { describe, expect, it } from "vite-plus/test";

import { queueNeighbors } from "./queue-neighbors.ts";

const queue = ["a", "b", "c"];

describe("queue neighbors", () => {
  it("gives the entries on either side", () => {
    expect(queueNeighbors(queue, 1, ["c"])).toEqual({ previous: "a", next: "c" });
  });

  it("stops at the first entry", () => {
    expect(queueNeighbors(queue, 0, ["b", "c"]).previous).toBeNull();
  });

  it("ends after the last entry unless the player projects a new cycle", () => {
    expect(queueNeighbors(queue, 2, []).next).toBeNull();
    expect(queueNeighbors(queue, 2, ["a", "b"]).next).toBe("a");
    expect(queueNeighbors(queue, 2, ["b", "a"]).next).toBe("b");
  });

  it("gives nothing without a current entry", () => {
    expect(queueNeighbors(queue, -1, ["c"])).toEqual({ previous: null, next: null });
  });
});

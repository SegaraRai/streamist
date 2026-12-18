import { describe, expect, it } from "vite-plus/test";

import { queueNeighbors } from "./queue-neighbors.ts";

const queue = ["a", "b", "c"];
const off = { repeat: "off", shuffle: false } as const;

describe("queue neighbors", () => {
  it("gives the entries on either side", () => {
    expect(queueNeighbors(queue, 1, off)).toEqual({ previous: "a", next: "c" });
  });

  it("stops at the first entry", () => {
    expect(queueNeighbors(queue, 0, off).previous).toBeNull();
  });

  it("ends after the last entry unless the queue repeats in order", () => {
    expect(queueNeighbors(queue, 2, off).next).toBeNull();
    expect(queueNeighbors(queue, 2, { repeat: "all", shuffle: false }).next).toBe("a");
    expect(queueNeighbors(queue, 2, { repeat: "all", shuffle: true }).next).toBeNull();
  });

  it("gives nothing without a current entry", () => {
    expect(queueNeighbors(queue, -1, off)).toEqual({ previous: null, next: null });
  });
});

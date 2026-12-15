import { describe, expect, it } from "vite-plus/test";

import { queueNeighbors } from "./queue-neighbors.ts";

const queue = ["a", "b", "c"].map((id) => ({ id }));

describe("queue neighbors", () => {
  it("gives the tracks on either side", () => {
    expect(queueNeighbors(queue, "b", "off")).toEqual({ previous: { id: "a" }, next: { id: "c" } });
  });

  it("ends after the last track unless the queue repeats", () => {
    expect(queueNeighbors(queue, "c", "off").next).toBeNull();
    expect(queueNeighbors(queue, "c", "all").next).toEqual({ id: "a" });
  });

  it("goes back from the first track to the last, as the button does", () => {
    expect(queueNeighbors(queue, "a", "off").previous).toEqual({ id: "c" });
  });

  it("has none for a lone track or one outside the queue", () => {
    expect(queueNeighbors([{ id: "a" }], "a", "all")).toEqual({ previous: null, next: null });
    expect(queueNeighbors(queue, "x", "all")).toEqual({ previous: null, next: null });
  });
});

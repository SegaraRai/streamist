import { describe, expect, it } from "vite-plus/test";

import { sortImages } from "./image-order.ts";

const image = (id: string, name: string, role: string | null, createdAt = "2026-01-01") => ({
  id,
  name,
  role,
  createdAt,
});

describe("image order", () => {
  it("puts roles first, then sorts by name, creation, and id", () => {
    const sorted = sortImages([
      image("e", "b", null),
      image("d", "a", null, "2026-01-02"),
      image("c", "a", null, "2026-01-01"),
      image("b", "z", "heroBackground"),
      image("a", "z", "artwork"),
      image("f", "a", null, "2026-01-01"),
    ]);
    expect(sorted.map(({ id }) => id)).toEqual(["a", "b", "c", "f", "d", "e"]);
  });

  it("compares numbers in names by value", () => {
    const sorted = sortImages([image("a", "scan 10", null), image("b", "scan 9", null)]);
    expect(sorted.map(({ id }) => id)).toEqual(["b", "a"]);
  });

  it("sorts using the name returned by nameOf instead of the current image name", () => {
    const images = [image("a", "zzz", null), image("b", "mmm", null)];
    const earlier = new Map([["a", "aaa"]]);
    const sorted = sortImages(images, (item) => earlier.get(item.id) ?? item.name);
    expect(sorted.map(({ id }) => id)).toEqual(["a", "b"]);
  });
});

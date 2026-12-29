import { describe, expect, it } from "vite-plus/test";

import { generateOrderPosition, type OrderPosition } from "./fractional-order.ts";
import { evenlySpacedOrder, planOrderedReorder, projectOrderedIds } from "./ordered-relations.ts";

describe("ordered relations", () => {
  it("seeds and projects an array in bytewise order", () => {
    const ids = ["track-c", "track-a", "track-b"];
    const seeded = evenlySpacedOrder(ids);
    expect(projectOrderedIds(seeded.toReversed())).toEqual(ids);
    expect(seeded.every(({ position }) => position.byteLength <= 50)).toBe(true);
  });

  it("plans a reorder by changing only the moved item position", () => {
    const seeded = evenlySpacedOrder(["a", "b", "c", "d"]);
    const moved = planOrderedReorder(seeded, { itemId: "d", beforeId: "b" });
    const updated = seeded.map((item) => (item.itemId === moved.itemId ? moved : item));

    expect(projectOrderedIds(updated)).toEqual(["a", "d", "b", "c"]);
    expect(updated.filter((item, index) => item.position !== seeded[index]?.position)).toHaveLength(
      1,
    );
  });

  it("can rebalance after key exhaustion", () => {
    const [lower, initialUpper] = evenlySpacedOrder(["lower", "upper"]).map(
      ({ position }) => position,
    ) as [OrderPosition, OrderPosition];
    let upper = initialUpper;
    expect(() => {
      for (let attempt = 0; attempt < 10_000; attempt += 1) {
        upper = generateOrderPosition(lower, upper);
      }
    }).toThrow();
    const rebalanced = evenlySpacedOrder(["a", "b", "c"]);
    expect(projectOrderedIds(rebalanced)).toEqual(["a", "b", "c"]);
    expect(rebalanced.every(({ position }) => position.byteLength <= 50)).toBe(true);
  });
});

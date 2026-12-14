import { describe, expect, it } from "vite-plus/test";

import {
  generateOrderPosition,
  generateOrderPositions,
  type OrderPosition,
} from "./fractional-order.ts";

describe("fractional ordering", () => {
  const compare = (left: Uint8Array, right: Uint8Array): number => {
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      const difference = (left[index] ?? 0) - (right[index] ?? 0);
      if (difference !== 0) {
        return difference;
      }
    }
    return left.length - right.length;
  };

  it("generates a lexically ordered initial sequence", () => {
    const positions = generateOrderPositions(100);
    expect(positions).toHaveLength(100);
    expect(positions.toSorted(compare)).toEqual(positions);
    expect(new Set(positions.map((position) => [...position].join(","))).size).toBe(
      positions.length,
    );
  });

  it("generates positions inside and outside existing bounds", () => {
    const [first, second] = generateOrderPositions(2) as [OrderPosition, OrderPosition];
    const middle = generateOrderPosition(first, second);
    expect(compare(first, middle) < 0 && compare(middle, second) < 0).toBe(true);
    expect(compare(generateOrderPosition(null, first), first)).toBeLessThan(0);
    expect(compare(generateOrderPosition(second, null), second)).toBeGreaterThan(0);
  });

  it("supports an empty initial sequence", () => {
    expect(generateOrderPositions(0)).toEqual([]);
  });
});

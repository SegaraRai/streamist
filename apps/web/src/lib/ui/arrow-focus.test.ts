import { describe, expect, it } from "vite-plus/test";

import { arrowTarget, scrollDistance } from "./arrow-focus.ts";

describe("arrowTarget", () => {
  it("navigates sequentially through a list and stops at bounds", () => {
    expect(arrowTarget("ArrowDown", 0, { count: 3 })).toBe(1);
    expect(arrowTarget("ArrowUp", 0, { count: 3 })).toBeUndefined();
    expect(arrowTarget("ArrowDown", 2, { count: 3 })).toBeUndefined();
    expect(arrowTarget("ArrowRight", 0, { count: 3 })).toBeUndefined();
  });

  it("jumps by page size and clamps at list boundaries", () => {
    expect(arrowTarget("PageDown", 1, { count: 10, page: 5 })).toBe(6);
    expect(arrowTarget("PageDown", 8, { count: 10, page: 5 })).toBe(9);
    expect(arrowTarget("PageUp", 2, { count: 10, page: 5 })).toBe(0);
    expect(arrowTarget("PageDown", 1, { count: 10 })).toBeUndefined();
    expect(arrowTarget("End", 1, { count: 10 })).toBe(9);
  });

  it("navigates a 2D grid, clamping into a partial last row", () => {
    const grid = { count: 7, columns: 3 };
    expect(arrowTarget("ArrowRight", 2, grid)).toBe(3);
    expect(arrowTarget("ArrowLeft", 0, grid)).toBeUndefined();
    expect(arrowTarget("ArrowDown", 1, grid)).toBe(4);
    expect(arrowTarget("ArrowDown", 5, grid)).toBe(6);
    expect(arrowTarget("ArrowDown", 6, grid)).toBeUndefined();
    expect(arrowTarget("ArrowUp", 2, grid)).toBeUndefined();
  });
});

describe("scrollDistance", () => {
  it("returns zero when already visible and scrolls minimally otherwise", () => {
    expect(scrollDistance(200, 260, 100, 600)).toBe(0);
    expect(scrollDistance(40, 100, 100, 600)).toBe(-60);
    expect(scrollDistance(580, 640, 100, 600)).toBe(40);
    expect(scrollDistance(90, 900, 100, 600)).toBe(-10);
  });
});

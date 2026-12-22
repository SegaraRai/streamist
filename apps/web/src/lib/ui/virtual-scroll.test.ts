import { describe, expect, it } from "vite-plus/test";

import { virtualScrollOffset } from "./virtual-scroll.ts";

describe("virtual scroll viewport offsets", () => {
  it("uses the element scroll position when the list is its own scroll root", () => {
    expect(virtualScrollOffset(2_600, 80, 80, true)).toBe(2_600);
  });

  it("subtracts the list position when a parent is the scroll root", () => {
    expect(virtualScrollOffset(2_600, 0, -2_400, false)).toBe(2_400);
  });

  it("does not report scrolling before an externally scrolled list reaches the viewport", () => {
    expect(virtualScrollOffset(120, 0, 180, false)).toBe(0);
  });
});

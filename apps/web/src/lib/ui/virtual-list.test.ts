import { describe, expect, it } from "vite-plus/test";

import {
  virtualGridWindow,
  virtualGridWindowIncludingIndex,
  virtualWindow,
} from "./virtual-list.ts";

describe("track list virtualization", () => {
  it("keeps a 10k track library bounded to the viewport and overscan", () => {
    const window = virtualWindow(10_000, 5_000 * 64, 640, 64, 4);
    expect(window.end - window.start).toBeLessThanOrEqual(18);
    expect(window.start).toBe(4_996);
  });

  it("clamps the final window to available rows", () => {
    expect(virtualWindow(3, 1000, 640, 64)).toEqual({ start: 2, end: 3 });
  });
});

describe("collection grid virtualization", () => {
  it("renders complete rows around the viewport", () => {
    expect(virtualGridWindow(1_000, 5, 20 * 240, 720, 240, 2)).toEqual({
      start: 90,
      end: 125,
      startRow: 18,
      endRow: 25,
    });
  });

  it("clamps partial final rows to the collection count", () => {
    expect(virtualGridWindow(22, 5, 10_000, 720, 240, 2)).toEqual({
      start: 20,
      end: 22,
      startRow: 4,
      endRow: 5,
    });
  });

  it("renders a history transition target before scroll restoration is measured", () => {
    expect(virtualGridWindowIncludingIndex(1_000, 5, 0, 720, 240, 502)).toEqual({
      start: 490,
      end: 525,
      startRow: 98,
      endRow: 105,
    });
  });

  it("keeps the measured window when it already contains the transition target", () => {
    expect(virtualGridWindowIncludingIndex(1_000, 5, 20 * 240, 720, 240, 102)).toEqual({
      start: 90,
      end: 125,
      startRow: 18,
      endRow: 25,
    });
  });
});

import { describe, expect, it } from "vite-plus/test";

import {
  contiguousRows,
  fixedRowWindow,
  gridMetrics,
  listScrollOffset,
  overscanRows,
} from "./rows.ts";

describe("fixedRowWindow", () => {
  it("keeps a 10k track library bounded to the viewport and overscan", () => {
    const window = fixedRowWindow(10_000, 5_000 * 64, 640, 64, 4);
    expect(window.end - window.start).toBeLessThanOrEqual(18);
    expect(window.start).toBe(4_996);
  });

  it("clamps the final window to available rows", () => {
    expect(fixedRowWindow(3, 1000, 640, 64)).toEqual({ start: 2, end: 3 });
  });
});

describe("overscan", () => {
  it("covers the same distance with rows of any height", () => {
    expect(overscanRows(68)).toBe(6);
    expect(overscanRows(245)).toBe(2);
    expect(overscanRows(900)).toBe(1);
  });
});

describe("list scroll offsets", () => {
  it("uses the element scroll position when the list is its own scroll root", () => {
    expect(listScrollOffset(2_600, 80, 80, true)).toBe(2_600);
  });

  it("subtracts the list position when a parent is the scroll root", () => {
    expect(listScrollOffset(2_600, 0, -2_400, false)).toBe(2_400);
  });

  it("does not report scrolling before an externally scrolled list reaches the viewport", () => {
    expect(listScrollOffset(120, 0, 180, false)).toBe(0);
  });
});

describe("contiguousRows", () => {
  const range = {
    startIndex: 20,
    endIndex: 22,
    overscan: 2,
    count: 200,
  };

  it("includes visible rows and overscan on both sides", () => {
    expect(contiguousRows(range)).toEqual([18, 19, 20, 21, 22, 23, 24]);
  });

  it("clamps indices to grid bounds", () => {
    expect(
      contiguousRows({
        ...range,
        startIndex: 0,
        endIndex: 1,
        count: 3,
      }),
    ).toEqual([0, 1, 2]);
  });

  it("centers the window around a transition target before scroll restoration", () => {
    expect(contiguousRows(range, 100)).toEqual([98, 99, 100, 101, 102, 103, 104]);
  });

  it("keeps the viewport window when the target is already included or out of bounds", () => {
    expect(contiguousRows(range, 24)).toEqual(contiguousRows(range));
    expect(contiguousRows(range, 200)).toEqual(contiguousRows(range));
  });
});

describe("grid metrics", () => {
  it("reads the columns and every row from the computed style", () => {
    expect(
      gridMetrics({
        gridTemplateColumns: "183px 183px",
        gridTemplateRows: "281px 265.5px",
        rowGap: "24px",
      }),
    ).toEqual({
      columns: 2,
      rowHeights: [281, 265.5],
      rowGap: 24,
    });
  });

  it("parses a grid with rowGap normal as 0", () => {
    expect(
      gridMetrics({
        gridTemplateColumns: "390px",
        gridTemplateRows: "64px",
        rowGap: "normal",
      }),
    ).toEqual({
      columns: 1,
      rowHeights: [64],
      rowGap: 0,
    });
  });

  it("returns null for an empty or unlaid-out grid", () => {
    expect(
      gridMetrics({
        gridTemplateColumns: "183px 183px",
        gridTemplateRows: "none",
        rowGap: "24px",
      }),
    ).toBeNull();
  });
});

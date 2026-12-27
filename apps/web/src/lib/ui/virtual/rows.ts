import type { Range } from "@tanstack/virtual-core";

/**
 * Overscan buffer in pixels beyond each viewport edge so native compositor scrolling stays ahead
 * of JS updates (Android's max fling of 8000 px/s covers ~400 px in 3 frames at 60 Hz).
 */
export const OVERSCAN = 400;

/** Returns the number of rows needed to cover `OVERSCAN` pixels. */
export function overscanRows(rowHeight: number): number {
  return rowHeight > 0 ? Math.ceil(OVERSCAN / rowHeight) : 1;
}

export interface RowWindow {
  start: number;
  end: number;
}

/** Computes the `[start, end)` row window for uniform-height rows including overscan. */
export function fixedRowWindow(
  count: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = overscanRows(rowHeight),
): RowWindow {
  if (count <= 0) {
    return {
      start: 0,
      end: 0,
    };
  }
  const visibleStart = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visibleCount = Math.ceil(Math.max(rowHeight, viewportHeight) / rowHeight);
  const start = Math.min(count - 1, Math.max(0, visibleStart - overscan));
  return {
    start,
    end: Math.min(count, visibleStart + visibleCount + overscan),
  };
}

/** Computes how many pixels a list is scrolled past its top for either self or ancestor scrolling. */
export function listScrollOffset(
  rootScrollTop: number,
  rootTop: number,
  contentTop: number,
  selfScrolling: boolean,
): number {
  if (selfScrolling) {
    return Math.max(0, rootScrollTop);
  }
  const contentOffset = contentTop - rootTop + rootScrollTop;
  return Math.max(0, rootScrollTop - contentOffset);
}

/**
 * Returns a contiguous array of row indices covering `range` plus overscan, or shifted around
 * `include` if that row falls outside the current window.
 */
export function contiguousRows(range: Range, include = -1): number[] {
  const span = range.endIndex - range.startIndex;
  let first = Math.max(0, range.startIndex - range.overscan);
  let last = Math.min(range.count - 1, range.endIndex + range.overscan);
  if (include >= 0 && include < range.count && (include < first || include > last)) {
    first = Math.max(0, include - range.overscan);
    last = Math.min(range.count - 1, include + span + range.overscan);
  }
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, offset) => first + offset);
}

export interface GridMetrics {
  columns: number;
  /** Height of each rendered row in pixels, excluding row gap. */
  rowHeights: number[];
  rowGap: number;
}

/** Parses column count, row heights, and row gap from a grid's computed style, or null if empty. */
export function gridMetrics(
  styles: Pick<CSSStyleDeclaration, "gridTemplateColumns" | "gridTemplateRows" | "rowGap">,
): GridMetrics | null {
  const columns = styles.gridTemplateColumns.split(" ").filter(Boolean).length;
  // `gridTemplateRows` is `"none"` when no rows are rendered.
  const rowHeights = styles.gridTemplateRows
    .split(" ")
    .map((height) => Number.parseFloat(height))
    .filter((height) => height > 0);
  if (!columns || !rowHeights.length) {
    return null;
  }
  return {
    columns,
    rowHeights,
    rowGap: Number.parseFloat(styles.rowGap) || 0,
  };
}

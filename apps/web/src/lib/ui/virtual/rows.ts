import type { Range } from "@tanstack/virtual-core";

/**
 * How far beyond the screen lists are drawn, in pixels. The browser scrolls without waiting for
 * scripts, so this is what shows until they catch up: Android's fastest fling, 8000 pixels a
 * second (`ViewConfiguration`), covers 400 in three frames of a 60 Hz screen.
 */
export const OVERSCAN = 400;

/**
 * The screen the server draws for, which it cannot know: as high as a 4K monitor without scaling.
 * What is too much is taken away when the browser has measured, below what shows.
 */
export const UNMEASURED_VIEWPORT = 2160;

/** The rows that cover `OVERSCAN`. */
export function overscanRows(rowHeight: number): number {
  return rowHeight > 0 ? Math.ceil(OVERSCAN / rowHeight) : 1;
}

export interface RowWindow {
  start: number;
  end: number;
}

/** The rows of one height that a scroll offset shows, and the overscan on either side. */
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

/** How far a list is scrolled past its own top, when it or an element around it scrolls. */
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
 * The rows to draw for a range, without a break between them: the ones it shows and its overscan,
 * or as many around `include` when that row is not among them.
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
  /** The height of every row, without the gap. */
  rowHeights: number[];
  rowGap: number;
}

/** Reads a laid out grid from its computed style; null while it has no rows. */
export function gridMetrics(
  styles: Pick<CSSStyleDeclaration, "gridTemplateColumns" | "gridTemplateRows" | "rowGap">,
): GridMetrics | null {
  const columns = styles.gridTemplateColumns.split(" ").filter(Boolean).length;
  // Not a number without any rows, where the value is `none`.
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

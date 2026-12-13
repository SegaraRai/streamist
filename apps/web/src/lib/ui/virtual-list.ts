export interface VirtualWindow {
  start: number;
  end: number;
}

export interface VirtualGridWindow extends VirtualWindow {
  startRow: number;
  endRow: number;
}

export function virtualWindow(
  count: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = 4,
): VirtualWindow {
  if (count <= 0) {
    return { start: 0, end: 0 };
  }
  const visibleStart = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visibleCount = Math.ceil(Math.max(rowHeight, viewportHeight) / rowHeight);
  const start = Math.min(count - 1, Math.max(0, visibleStart - overscan));
  return { start, end: Math.min(count, visibleStart + visibleCount + overscan) };
}

export function virtualGridWindow(
  count: number,
  columns: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = 2,
): VirtualGridWindow {
  const safeColumns = Math.max(1, Math.floor(columns));
  const rowCount = Math.ceil(count / safeColumns);
  const rows = virtualWindow(rowCount, scrollTop, viewportHeight, rowHeight, overscan);
  return {
    start: Math.min(count, rows.start * safeColumns),
    end: Math.min(count, rows.end * safeColumns),
    startRow: rows.start,
    endRow: rows.end,
  };
}

export function virtualGridWindowIncludingIndex(
  count: number,
  columns: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  index: number,
  overscan = 2,
): VirtualGridWindow {
  const measured = virtualGridWindow(
    count,
    columns,
    scrollTop,
    viewportHeight,
    rowHeight,
    overscan,
  );
  if (index < 0 || index >= count || (index >= measured.start && index < measured.end)) {
    return measured;
  }

  const targetRow = Math.floor(index / Math.max(1, Math.floor(columns)));
  return virtualGridWindow(
    count,
    columns,
    targetRow * rowHeight,
    viewportHeight,
    rowHeight,
    overscan,
  );
}

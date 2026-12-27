import {
  observeWindowOffset,
  observeWindowRect,
  Virtualizer,
  windowScroll,
  type VirtualizerOptions,
} from "@tanstack/virtual-core";
import { untrack } from "svelte";
import type { Attachment } from "svelte/attachments";

import { firstCardCount, UNMEASURED_VIEWPORT } from "./first-draw.ts";
import { contiguousRows, gridMetrics, overscanRows } from "./rows.ts";

const MAX_REMEMBERED_ROWS = 20_000;

interface GridLayout {
  columns: number;
  width: number;
  rowGap: number;
  /**
   * Fallback height estimate for unmeasured rows at this width. Uses the smallest observed row
   * height so total height only grows as rows are measured, avoiding scroll jump-backs at the bottom.
   */
  estimate: number;
}

export interface MeasuredGridOptions {
  /** Cache key shared across grids with identical card layouts to reuse measured row heights. */
  kind: () => string;
  /** Ordered list of unique item keys. */
  keys: () => readonly string[];
  /** Optional item index forced into the rendered window regardless of scroll position, or -1. */
  include?: () => number;
}

export interface GridWindow {
  /** Inclusive start and exclusive end item indices to render. */
  start: number;
  end: number;
  /** Vertical translation (px) for the first rendered row. */
  offset: number;
  /** Total virtualized height (px), or null until initial browser layout measurement. */
  totalHeight: number | null;
}

/*
 * Module-level caches outlive individual grid instances so browser back-navigation can restore
 * scroll position accurately before upper rows are re-rendered.
 */
const layouts = new Map<string, GridLayout>();
const rowHeights = new Map<string, number>();

/** Snaps pixel values to 1/64 px increments to normalize subpixel computed-style rounding. */
const snap = (pixels: number) => Math.round(pixels * 64) / 64;

/**
 * Returns the document scroll offset, accounting for `scroll-lock.ts` shifting `document.body`
 * while `window.scrollY` is 0.
 */
const pageOffset = () => -document.body.getBoundingClientRect().top;

/**
 * Virtualized CSS grid for variable-height rows (e.g. multi-line titles). Renders a contiguous
 * slice inside a translated CSS grid so native grid layout determines row heights, measuring the
 * first card of each row via TanStack Virtual with scroll-position adjustment for momentum scrolls.
 * Use `FixedRows` when all rows share a known fixed height.
 */
export class MeasuredGrid {
  #options: MeasuredGridOptions;
  #layout = $state.raw<GridLayout | null>(null);
  #margin = $state(0);
  #version = $state(0);
  #report: (() => void) | null = null;
  #virtualizer: Virtualizer<Window, HTMLElement, string>;

  readonly #fixedOptions = {
    initialRect: {
      width: 0,
      height: globalThis.innerHeight ?? UNMEASURED_VIEWPORT,
    },
    getScrollElement: () => globalThis.window ?? null,
    scrollToFn: windowScroll,
    observeElementRect: observeWindowRect,
    observeElementOffset: (instance, report) => {
      this.#report = () => {
        report(pageOffset(), false);
      };
      return observeWindowOffset(instance, (_offset, scrolling) => {
        report(pageOffset(), scrolling);
      });
    },
    measureElement: (card, entry, instance) => {
      const key = instance.options.getItemKey(instance.indexFromElement(card));
      const known = entry ? undefined : instance.itemSizeCache.get(key);
      if (known !== undefined) {
        return known;
      }
      // Avoid getBoundingClientRect() height: subpixel rounding varies by scroll offset and causes
      // measurement oscillation.
      const height = snap(
        entry?.borderBoxSize[0]?.blockSize ?? Number.parseFloat(getComputedStyle(card).height),
      );
      if (!(height > 0)) {
        return instance.options.estimateSize(instance.indexFromElement(card));
      }
      if (rowHeights.size >= MAX_REMEMBERED_ROWS) {
        rowHeights.clear();
      }
      rowHeights.set(key, height);
      return height;
    },
    onChange: () => {
      this.#version += 1;
    },
  } satisfies Partial<VirtualizerOptions<Window, HTMLElement, string>>;

  readonly #rowKey = $derived.by(() => {
    const keys = this.#options.keys();
    const layout = this.#layout;
    const prefix = `${this.#options.kind()}/${String(layout?.width)}/`;
    const columns = layout?.columns ?? 1;
    return (row: number) => prefix + (keys[row * columns] ?? String(row));
  });

  readonly #view = $derived.by(() => {
    this.#virtualizer.setOptions(this.#resolveOptions());
    return {
      // Reactive counter bumped by onChange since TanStack Virtualizer is not Svelte-reactive.
      version: this.#version,
      rows: this.#virtualizer.getVirtualItems(),
      totalHeight: this.#virtualizer.getTotalSize(),
    };
  });

  /** Active rendered window; falls back to `firstCardCount()` before initial layout measurement. */
  readonly window = $derived.by((): GridWindow => {
    const layout = this.#layout;
    if (!layout) {
      return { start: 0, end: firstCardCount(), offset: 0, totalHeight: null };
    }
    const { rows, totalHeight } = this.#view;
    const first = rows[0];
    const last = rows.at(-1);
    return {
      start: (first?.index ?? 0) * layout.columns,
      end: last ? (last.index + 1) * layout.columns : 0,
      offset: first ? first.start - this.#margin : 0,
      totalHeight,
    };
  });

  constructor(options: MeasuredGridOptions) {
    this.#options = options;
    this.#layout = untrack(() => layouts.get(options.kind()) ?? null);
    // Defer reading `options.keys()` until mount since callers may declare items after the grid.
    this.#virtualizer = new Virtualizer<Window, HTMLElement, string>({
      ...this.#fixedOptions,
      count: 0,
      estimateSize: () => 0,
    });
  }

  /** Measured column count, or null before initial layout. */
  get columns(): number | null {
    return this.#layout?.columns ?? null;
  }

  #resolveOptions(): VirtualizerOptions<Window, HTMLElement, string> {
    const layout = this.#layout;
    const rowKey = this.#rowKey;
    const columns = layout?.columns ?? 1;
    const include = this.#options.include?.() ?? -1;
    return {
      ...this.#fixedOptions,
      count: layout ? Math.ceil(this.#options.keys().length / columns) : 0,
      getItemKey: rowKey,
      estimateSize: (row) => rowHeights.get(rowKey(row)) ?? layout?.estimate ?? 0,
      gap: layout?.rowGap ?? 0,
      scrollMargin: this.#margin,
      overscan: overscanRows(layout?.estimate ?? 0),
      rangeExtractor: (range) =>
        contiguousRows(range, include < 0 ? -1 : Math.floor(include / columns)),
    };
  }

  /** Measures grid column count, row gap, and page top offset from computed styles. */
  #readLayout(grid: HTMLElement) {
    const metrics = gridMetrics(getComputedStyle(grid));
    if (!metrics) {
      return;
    }
    this.#margin = Math.round(
      (grid.parentElement ?? grid).getBoundingClientRect().top + pageOffset(),
    );
    const kind = this.#options.kind();
    const width = snap(Number.parseFloat(getComputedStyle(grid).width));
    const current = layouts.get(kind);
    if (
      this.#layout !== current ||
      current?.width !== width ||
      current.columns !== metrics.columns ||
      current.rowGap !== metrics.rowGap
    ) {
      const layout =
        current?.width === width &&
        current.columns === metrics.columns &&
        current.rowGap === metrics.rowGap
          ? current
          : {
              columns: metrics.columns,
              width,
              rowGap: metrics.rowGap,
              estimate: snap(Math.min(...metrics.rowHeights)),
            };
      const first = this.#layout === null;
      layouts.set(kind, layout);
      this.#layout = layout;
      if (first) {
        // Seed rowHeights from all initially rendered SSR rows before virtualization trims them,
        // keeping document height stable.
        metrics.rowHeights.forEach((height, row) => {
          rowHeights.set(this.#rowKey(row), snap(height));
        });
      }
    }
  }

  /** Synchronously re-reads scroll position without waiting for the next scroll event. */
  measure = () => {
    this.#report?.();
  };

  /** Returns the estimated offset and height of the row containing item `index`. */
  place(index: number) {
    const row = Math.floor(index / (this.#layout?.columns ?? 1));
    const place = this.#virtualizer.measurementsCache.at(row);
    return {
      offset: place ? place.start - this.#margin : 0,
      size: place?.size ?? 0,
    };
  }

  /** Svelte attachment placed on the inner grid element inside the full-height wrapper. */
  attach: Attachment<HTMLElement> = (grid) => {
    const read = () => {
      this.#readLayout(grid);
    };
    const observer = new ResizeObserver(read);
    observer.observe(grid);
    // Observe body because content above the grid can resize and shift its top offset.
    observer.observe(document.body);

    $effect(() => {
      // Re-measure when `kind` changes since different card layouts may have different column counts.
      this.#options.kind();
      untrack(read);
    });

    $effect(() => {
      // Invoke TanStack Virtual's internal adapter lifecycle hook.
      // oxlint-disable-next-line no-underscore-dangle
      return this.#virtualizer._didMount();
    });

    $effect(() => {
      const { rows } = this.#view;
      const columns = this.#layout?.columns ?? 1;
      untrack(() => {
        // oxlint-disable-next-line no-underscore-dangle
        this.#virtualizer._willUpdate();
        rows.forEach((row, offset) => {
          const card = grid.children[offset * columns];
          if (card instanceof HTMLElement) {
            card.dataset.index = String(row.index);
            this.#virtualizer.measureElement(card);
          }
        });
        this.#virtualizer.measureElement(null);
      });
    });

    return () => {
      observer.disconnect();
      this.#report = null;
    };
  };
}

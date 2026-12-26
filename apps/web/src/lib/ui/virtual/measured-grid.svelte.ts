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
   * Stands in for the rows of this width that have not been drawn yet. It is the lowest one seen,
   * so that the page only grows as they are drawn: a page that shrinks while it is scrolled to its
   * end jumps back.
   */
  estimate: number;
}

export interface MeasuredGridOptions {
  /** Names grids whose cards look alike; they share what they learn about their rows. */
  kind: () => string;
  /** The key of every item, in order. */
  keys: () => readonly string[];
  /** The index of an item to draw wherever the page is scrolled to, or -1. */
  include?: () => number;
}

export interface GridWindow {
  /** The items to draw. */
  start: number;
  end: number;
  /** Where the first of their rows starts, and how high all rows are together. */
  offset: number;
  /** Null until the browser has laid out the grid: it is then as high as what is drawn. */
  totalHeight: number | null;
}

/*
 * What this browser has learned outlives the grids: going back to a page restores its scroll
 * position before the rows above it are drawn, so their heights have to be known already.
 */
const layouts = new Map<string, GridLayout>();
const rowHeights = new Map<string, number>();

/** Layout works in 64ths of a pixel; computed styles are rounded a little differently. */
const snap = (pixels: number) => Math.round(pixels * 64) / 64;

/**
 * How far the page is scrolled. While a dialog locks the page, the body is shifted instead and
 * `scrollY` is zero (see scroll-lock.ts), but the same rows still show.
 */
const pageOffset = () => -document.body.getBoundingClientRect().top;

/**
 * A virtual CSS grid in the page whose rows may each have another height, such as with titles of
 * one line or two. The rows drawn are one grid, moved to where the first of them belongs, so the
 * browser lays them out as it would without virtualization; the first card of a row, stretched
 * to the height of the row, tells that height.
 *
 * TanStack Virtual keeps the heights and corrects the scroll position when a row above the
 * screen turns out higher or lower than thought, which takes care on every browser that scrolls
 * with momentum. A list whose rows have one known height needs none of it: see `FixedRows`.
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
      // Never from where the card is on the screen: those numbers are rounded differently at
      // each scroll offset, and a grid built on them does not come to rest.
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
      // The virtualizer is not reactive; this counts its changes.
      version: this.#version,
      rows: this.#virtualizer.getVirtualItems(),
      totalHeight: this.#virtualizer.getTotalSize(),
    };
  });

  /** Before the grid is laid out, what `firstCardCount` says. */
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
    // Its items may be declared after the grid, so they are not read before something is drawn.
    this.#virtualizer = new Virtualizer<Window, HTMLElement, string>({
      ...this.#fixedOptions,
      count: 0,
      estimateSize: () => 0,
    });
  }

  /** Null until the browser has laid out the grid. */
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

  /** Reads the columns, and where the grid starts in the page. */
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
        // Of what the server sent, every row is laid out now, and most are taken away next: with
        // their heights known, the page stays as high as it is.
        metrics.rowHeights.forEach((height, row) => {
          rowHeights.set(this.#rowKey(row), snap(height));
        });
      }
    }
  }

  /** Reads the scroll position now, rather than at the next scroll event. */
  measure = () => {
    this.#report?.();
  };

  /** Where the row of an item is in the grid, as far as is known. */
  place(index: number) {
    const row = Math.floor(index / (this.#layout?.columns ?? 1));
    const place = this.#virtualizer.measurementsCache.at(row);
    return {
      offset: place ? place.start - this.#margin : 0,
      size: place?.size ?? 0,
    };
  }

  /** Goes on the grid itself, whose parent is as high as all rows. */
  attach: Attachment<HTMLElement> = (grid) => {
    const read = () => {
      this.#readLayout(grid);
    };
    const observer = new ResizeObserver(read);
    observer.observe(grid);
    // What is above the grid may grow and move it.
    observer.observe(document.body);

    $effect(() => {
      // Cards of another kind may be laid out in other columns at the same width.
      this.#options.kind();
      untrack(read);
    });

    $effect(() => {
      // The virtualizer names what its framework adapters call this way.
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

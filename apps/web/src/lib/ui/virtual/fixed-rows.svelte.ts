import type { Attachment } from "svelte/attachments";

import { firstViewportHeight } from "./first-draw.ts";
import { fixedRowWindow, listScrollOffset } from "./rows.ts";

export interface FixedRowsOptions {
  count: () => number;
  /** In pixels, the same for every row; the styles of a row have to agree. */
  rowHeight: number;
}

/**
 * A virtual list whose rows all have one height that is known beforehand. Nothing is measured but
 * the scroll position, and nothing ever writes to it. Rows whose height depends on what they
 * show belong in a `MeasuredGrid`.
 */
export class FixedRows {
  #options: FixedRowsOptions;
  #measure: (() => void) | null = null;
  #scrollTop = $state(0);

  readonly rowHeight: number;
  viewportHeight = $state(firstViewportHeight());
  readonly window = $derived.by(() =>
    fixedRowWindow(this.#options.count(), this.#scrollTop, this.viewportHeight, this.rowHeight),
  );
  // As numbers, which stay equal while scrolling stays within a row: what reads them then does not
  // run again.
  readonly #start = $derived(this.window.start);
  readonly #end = $derived(this.window.end);
  readonly totalHeight = $derived.by(() => this.#options.count() * this.rowHeight);

  constructor(options: FixedRowsOptions) {
    this.#options = options;
    this.rowHeight = options.rowHeight;
  }

  /** The items to draw, each with its place in the whole list. */
  slice<T>(items: readonly T[]): {
    item: T;
    index: number;
  }[] {
    const start = this.#start;
    return items.slice(start, this.#end).map((item, offset) => ({
      item,
      index: start + offset,
    }));
  }

  offset(index: number) {
    return index * this.rowHeight;
  }

  /** Reads the scroll position now, rather than at the next scroll event. */
  measure = () => {
    this.#measure?.();
  };

  /**
   * Follows the scrolling of the page, of an element around the list, or of the list itself. An
   * element around the list is bound only after the list is attached: until then it is undefined,
   * and the rows stay those for `firstViewportHeight`. Never pass "self" in its place: a list that
   * does not scroll by itself is as high as all of its rows, which would all be drawn.
   */
  scrolledBy(
    scroller: "page" | "self" | HTMLElement | undefined,
  ): Attachment<HTMLElement> | undefined {
    if (!scroller) {
      return undefined;
    }

    return (node) => {
      const root = scroller === "page" ? null : scroller === "self" ? node : scroller;
      const measure = () => {
        const { top } = node.getBoundingClientRect();
        if (root) {
          this.#scrollTop = listScrollOffset(
            root.scrollTop,
            root.getBoundingClientRect().top,
            top,
            root === node,
          );
          this.viewportHeight = root.clientHeight;
        } else {
          this.#scrollTop = Math.max(0, -top);
          this.viewportHeight = globalThis.innerHeight;
        }
      };

      const observer = new ResizeObserver(measure);
      // What is above the list may grow and move it.
      observer.observe(root ?? document.body);
      if (root && root !== node) {
        observer.observe(node);
      }

      const target = root ?? globalThis;
      target.addEventListener("scroll", measure, {
        passive: true,
      });
      globalThis.addEventListener("resize", measure, {
        passive: true,
      });

      this.#measure = measure;
      measure();

      return () => {
        observer.disconnect();
        target.removeEventListener("scroll", measure);
        globalThis.removeEventListener("resize", measure);
        this.#measure = null;
      };
    };
  }
}

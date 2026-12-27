import type { Attachment } from "svelte/attachments";

import { firstViewportHeight } from "./first-draw.ts";
import { fixedRowWindow, listScrollOffset } from "./rows.ts";

export interface FixedRowsOptions {
  count: () => number;
  /** Uniform row height in pixels (must match CSS row height). */
  rowHeight: number;
}

/**
 * Virtual list for uniform, fixed-height rows. Only reads scroll position and never mutates it.
 * Use `MeasuredGrid` for variable-height rows.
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
  // Derive primitive indices so consumers do not re-run while scrolling within the same row.
  readonly #start = $derived(this.window.start);
  readonly #end = $derived(this.window.end);
  readonly totalHeight = $derived.by(() => this.#options.count() * this.rowHeight);

  constructor(options: FixedRowsOptions) {
    this.#options = options;
    this.rowHeight = options.rowHeight;
  }

  /** Returns the visible window slice of `items`, paired with each item's full-list index. */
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

  /** Synchronously re-reads scroll position without waiting for the next scroll event. */
  measure = () => {
    this.#measure?.();
  };

  /**
   * Attaches scroll tracking to `"page"`, `"self"`, or an ancestor scroll element. Ancestor
   * elements may be `undefined` until bound, keeping the initial `firstViewportHeight` window.
   * Do not pass `"self"` for non-scrolling lists, as that renders all rows.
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
      // Observe body/root because content above the list can resize and shift its offset.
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

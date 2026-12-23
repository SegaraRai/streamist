import { flushSync } from "svelte";
import type { Attachment } from "svelte/attachments";

/*
 * Arrow keys in long lists: they move the focus to the same control of another item, so that a
 * list can be walked without passing every control of every item. Tab still reaches them all.
 */

/** Whether a key press belongs to what has the focus rather than to the list around it. */
function isTaken(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !(event.target instanceof Element) ||
    event.target.closest("input, select, textarea, [popover], dialog") !== null
  );
}

/** The list item a key was pressed in, if the list may act on that key. */
export function arrowItem(event: KeyboardEvent, selector: string): HTMLElement | null {
  return isTaken(event) ? null : (event.target as Element).closest<HTMLElement>(selector);
}

const LIST_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/**
 * Whether a list takes a key even where it leads nowhere: at the end of the list it stops there
 * rather than scrolling the page away from the focus.
 */
export function isListKey(key: string, { columns }: { columns?: number } = {}): boolean {
  return (
    LIST_KEYS.has(key) || (columns !== undefined && (key === "ArrowLeft" || key === "ArrowRight"))
  );
}

/**
 * The item a key leads to, or undefined when it leads nowhere.
 * Left and right only lead somewhere in a grid, and the page keys where `page` is given.
 */
export function arrowTarget(
  key: string,
  index: number,
  { count, columns, page }: { count: number; columns?: number; page?: number },
): number | undefined {
  const last = count - 1;
  const row = columns ?? 1;
  let next: number | undefined;
  switch (key) {
    case "ArrowUp":
      next = index - row;
      break;
    case "ArrowDown":
      // From above a short last row, the item at its end.
      next =
        Math.floor(index / row) < Math.floor(last / row) ? Math.min(last, index + row) : undefined;
      break;
    case "ArrowLeft":
      next = columns ? index - 1 : undefined;
      break;
    case "ArrowRight":
      next = columns ? index + 1 : undefined;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = last;
      break;
    case "PageUp":
      next = page ? Math.max(0, index - page) : undefined;
      break;
    case "PageDown":
      next = page ? Math.min(last, index + page) : undefined;
      break;
  }
  return next === undefined || next === index || next < 0 || next > last ? undefined : next;
}

/** How far to scroll so that a span shows between two edges; its start wins when it is larger. */
export function scrollDistance(start: number, end: number, top: number, bottom: number): number {
  if (start < top || end - start > bottom - top) {
    return start - top;
  }
  return end > bottom ? end - bottom : 0;
}

/** Scrolls the page until a span of a list shows between the header and the player. */
function revealInPage(list: Element, offset: number, size: number) {
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(document.documentElement);
  const start = list.getBoundingClientRect().top + offset;
  const top = scrollDistance(
    start,
    start + size,
    Number.parseFloat(scrollPaddingTop) || 0,
    innerHeight - (Number.parseFloat(scrollPaddingBottom) || 0),
  );
  if (Math.abs(top) >= 1) {
    scrollBy({
      top,
      behavior: "instant",
    });
  }
}

export interface Place {
  x: number;
  y: number;
}

export function placeIn(item: Element, control: Element): Place {
  const bounds = control.getBoundingClientRect();
  const origin = item.getBoundingClientRect();
  return { x: bounds.left - origin.left, y: bounds.top - origin.top };
}

/** Focuses the control of an item nearest to where another item had it. */
function focusAt(item: Element, wanted: Place, options?: FocusOptions) {
  let best: { control: HTMLElement; distance: number } | undefined;
  for (const control of item.querySelectorAll<HTMLElement>(
    ':is(a[href],button:enabled):not([tabindex="-1"])',
  )) {
    if (control.closest("[popover]") || !control.getClientRects().length) {
      continue;
    }
    const { x, y } = placeIn(item, control);
    const distance = Math.hypot(x - wanted.x, y - wanted.y);
    if (!best || distance < best.distance) {
      best = {
        control,
        distance,
      };
    }
  }
  best?.control.focus(options);
}

export interface VirtualTarget {
  list: HTMLElement;
  /** Where in the list the item to focus lies, and how tall it is. */
  offset: number;
  size: number;
  /** Reads the scroll position, so that the list renders what now shows. */
  measure: () => void;
  find: () => Element | null;
}

/** Moves the focus to an item of a virtual list in the page, rendering it first if need be. */
export function focusVirtualItem(event: KeyboardEvent, item: HTMLElement, target: VirtualTarget) {
  event.preventDefault();
  // The item left behind may be gone after scrolling.
  focusVirtualPlace(placeIn(item, event.target as Element), target);
}

/** Focuses the control nearest `place` in an item of a virtual list, rendering it first. */
export function focusVirtualPlace(
  place: Place,
  { list, offset, size, measure, find }: VirtualTarget,
) {
  revealInPage(list, offset, size);
  // At once, so that a key pressed right after this one starts from the new item.
  flushSync(measure);
  const target = find();
  if (target) {
    // Rows that are measured as they are drawn may not be where they were thought to be.
    revealInPage(target, 0, target.getBoundingClientRect().height);
    focusAt(target, place, {
      preventScroll: true,
    });
  }
}

/** Up and down between the items of a list that always renders the neighbours of what it shows. */
export function arrowKeysBetween(selector: string): Attachment<HTMLElement> {
  return (list) => {
    const listener = (event: KeyboardEvent) => {
      const item = arrowItem(event, selector);
      if (!item || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) {
        return;
      }
      const items = [...list.querySelectorAll(selector)];
      const next = items[items.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1)];
      // At either end the key stops there rather than scrolling the list away from the focus.
      event.preventDefault();
      if (next) {
        focusAt(next, placeIn(item, event.target as Element));
      }
    };

    list.addEventListener("keydown", listener);
    return () => {
      list.removeEventListener("keydown", listener);
    };
  };
}

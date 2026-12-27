import { flushSync } from "svelte";
import type { Attachment } from "svelte/attachments";

/*
 * Keyboard arrow navigation for long lists and grids: moves focus to the matching control in an
 * adjacent item so users do not have to Tab through every control in every row. Tab still reaches
 * all controls normally.
 */

/** Returns true when the key event should be handled by the focused control rather than the list. */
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

/** Returns the enclosing list item element for a navigable key event, or null if the event is ignored. */
export function arrowItem(event: KeyboardEvent, selector: string): HTMLElement | null {
  return isTaken(event) ? null : (event.target as Element).closest<HTMLElement>(selector);
}

const LIST_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/**
 * Returns whether the list should consume `key` even at list boundaries (preventing page scroll
 * away from the focused item).
 */
export function isListKey(key: string, { columns }: { columns?: number } = {}): boolean {
  return (
    LIST_KEYS.has(key) || (columns !== undefined && (key === "ArrowLeft" || key === "ArrowRight"))
  );
}

/**
 * Computes the target item index for `key`, or `undefined` if no movement is possible.
 * Left/Right require `columns` (grid mode); PageUp/PageDown require `page`.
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
      // Clamp into the final item when moving down into a shorter last row.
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

/** Computes the minimal scroll delta to bring `[start, end]` within `[top, bottom]`, prioritizing `start`. */
export function scrollDistance(start: number, end: number, top: number, bottom: number): number {
  if (start < top || end - start > bottom - top) {
    return start - top;
  }
  return end > bottom ? end - bottom : 0;
}

/** Scrolls the window so the item span is visible between the sticky header and player bar. */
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

/** Focuses the interactive control inside `item` closest to `wanted`. */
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
  /** Item offset and height within the virtualized list. */
  offset: number;
  size: number;
  /** Forces the virtual list to re-read scroll position and render the target item. */
  measure: () => void;
  find: () => Element | null;
}

/** Scrolls a virtualized target item into view, renders it synchronously, and moves focus to it. */
export function focusVirtualItem(event: KeyboardEvent, item: HTMLElement, target: VirtualTarget) {
  event.preventDefault();
  // Capture control coordinates before scrolling in case the source item unmounts.
  focusVirtualPlace(placeIn(item, event.target as Element), target);
}

/** Scrolls a virtual list to `target`, renders it synchronously, and focuses the control nearest `place`. */
export function focusVirtualPlace(
  place: Place,
  { list, offset, size, measure, find }: VirtualTarget,
) {
  revealInPage(list, offset, size);
  // Flush synchronously so rapid consecutive key presses start from the newly focused item.
  flushSync(measure);
  const target = find();
  if (target) {
    // Re-reveal after measurement because dynamically sized grid rows may shift slightly.
    revealInPage(target, 0, target.getBoundingClientRect().height);
    focusAt(target, place, {
      preventScroll: true,
    });
  }
}

/*
 * Coordinated keyboard navigation across `[data-list-group]` sections (e.g. album discs or search
 * result groups): navigating past one list enters the next, ArrowUp from the first list focuses
 * `[data-list-field]`, and Home/End jump to the group ends. Lists sharing a `data-list` kind
 * preserve the focused control position across transitions.
 */

/** Payload delivered when focus transfers into a list from a neighboring list. */
export interface ListEntry {
  /** Navigation key that triggered entry (ArrowDown/Home enter at start; ArrowUp/End enter at end). */
  key: string;
  place: Place;
}

const entryEvent = "listentry";

/** Registers a handler for cross-list focus transfers into this list. */
export function onListEntry(enter: (entry: ListEntry) => void): Attachment<HTMLElement> {
  return (list) => {
    const listener = (event: Event) => {
      enter((event as CustomEvent<ListEntry>).detail);
    };
    list.addEventListener(entryEvent, listener);
    return () => {
      list.removeEventListener(entryEvent, listener);
    };
  };
}

/** Dispatches a focus-entry event into `list`, defaulting to the first control of the target item. */
export function enterList(list: Element, key: string, place: Place = { x: 0, y: 0 }) {
  const detail: ListEntry = { key, place };
  list.dispatchEvent(new CustomEvent(entryEvent, { detail }));
}

/** Transfers focus from `list` to an adjacent list or search field within the same `[data-list-group]`. */
export function passToNeighbour(event: KeyboardEvent, list: HTMLElement, item: Element): boolean {
  const group = list.closest("[data-list-group]");
  const lists = [...(group?.querySelectorAll<HTMLElement>("[data-list]") ?? [])];
  const at = lists.indexOf(list);
  if (!group || at < 0) {
    return false;
  }
  let next: HTMLElement | undefined;
  switch (event.key) {
    case "ArrowUp":
    case "PageUp":
      next = lists[at - 1];
      break;
    case "ArrowDown":
    case "PageDown":
      next = lists[at + 1];
      break;
    case "Home":
      next = lists[0];
      break;
    case "End":
      next = lists.at(-1);
      break;
  }
  if (next && next !== list) {
    const sameKind = next.dataset.list === list.dataset.list;
    enterList(next, event.key, sameKind ? placeIn(item, event.target as Element) : undefined);
    return true;
  }
  const field =
    event.key === "ArrowUp" ? group.querySelector<HTMLElement>("[data-list-field]") : null;
  field?.focus();
  return field !== null;
}

/** Enables Up/Down arrow navigation between rendered items matching `selector`. */
export function arrowKeysBetween(selector: string): Attachment<HTMLElement> {
  return (list) => {
    const listener = (event: KeyboardEvent) => {
      const item = arrowItem(event, selector);
      if (!item || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) {
        return;
      }
      const items = [...list.querySelectorAll(selector)];
      const next = items[items.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1)];
      // Consume ArrowUp/ArrowDown at boundaries to prevent scrolling the container away from focus.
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

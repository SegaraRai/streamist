import type { Attachment } from "svelte/attachments";

/** Shorter than the browsers' own long press, which then finds this one done. */
const HOLD_MILLIS = 450;
/** A tap or the start of a scroll is over by then, and does not show as a press. */
const SHOW_MILLIS = 100;
/** How far a finger may stray while it holds. */
const SLOP = 10;
/** The click that follows the release comes within this time. */
const CLICK_MILLIS = 100;

export interface LongPress {
  x: number;
  y: number;
  /** The finger, which is still down. */
  pointerId: number;
}

/**
 * Calls `fire` when a finger rests on the node. What the same touch would do besides is left out:
 * the click on release, scrolling, dragging, and the browser's own menu. Safari sends no
 * `contextmenu` for a long press, so a timer decides, unless the browser's event is first. The node
 * has `data-long-press="holding"` meanwhile, which `press-row` and `press-card` style.
 */
export function onLongPress(
  accepts: (target: Element) => boolean,
  fire: (press: LongPress) => void,
): Attachment<HTMLElement> {
  return (node) => {
    let press: (LongPress & { fired: boolean }) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let showTimer: ReturnType<typeof setTimeout> | undefined;

    const release = () => {
      clearTimeout(timer);
      clearTimeout(showTimer);
      node.dataset.longPress = "";
    };

    const swallow = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
      }
      event.stopPropagation();
    };

    const hold = () => {
      if (!press || press.fired) {
        return;
      }
      release();
      press.fired = true;
      window.addEventListener("touchmove", swallow, { capture: true, passive: false });
      window.addEventListener("click", swallow, { capture: true });
      const { x, y, pointerId } = press;
      fire({ x, y, pointerId });
    };

    const end = () => {
      release();
      window.removeEventListener("pointermove", move, { capture: true });
      window.removeEventListener("pointerup", end, { capture: true });
      window.removeEventListener("pointercancel", end, { capture: true });
      if (press?.fired) {
        window.removeEventListener("touchmove", swallow, { capture: true });
        setTimeout(() => {
          window.removeEventListener("click", swallow, { capture: true });
        }, CLICK_MILLIS);
      }
      press = null;
    };

    const move = (event: PointerEvent) => {
      if (
        press &&
        !press.fired &&
        event.pointerId === press.pointerId &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLOP
      ) {
        end();
      }
    };

    const start = (event: PointerEvent) => {
      if (event.pointerType !== "touch") {
        return;
      }
      if (press) {
        // A second finger makes it another gesture.
        if (!press.fired) {
          end();
        }
        return;
      }
      if (!event.isPrimary || !(event.target instanceof Element) || !accepts(event.target)) {
        return;
      }
      press = { x: event.clientX, y: event.clientY, pointerId: event.pointerId, fired: false };
      timer = setTimeout(hold, HOLD_MILLIS);
      showTimer = setTimeout(() => {
        node.dataset.longPress = "holding";
      }, SHOW_MILLIS);
      window.addEventListener("pointermove", move, { capture: true });
      window.addEventListener("pointerup", end, { capture: true });
      window.addEventListener("pointercancel", end, { capture: true });
    };

    const contextMenu = (event: MouseEvent) => {
      if (press) {
        event.preventDefault();
        hold();
      }
    };

    const dragStart = (event: DragEvent) => {
      if (press) {
        event.preventDefault();
      }
    };

    node.dataset.longPress = "";
    node.addEventListener("pointerdown", start);
    node.addEventListener("contextmenu", contextMenu);
    node.addEventListener("dragstart", dragStart);
    return () => {
      end();
      delete node.dataset.longPress;
      node.removeEventListener("pointerdown", start);
      node.removeEventListener("contextmenu", contextMenu);
      node.removeEventListener("dragstart", dragStart);
    };
  };
}

import type { Attachment } from "svelte/attachments";

/** Long-press hold duration (ms), shorter than native browser long-press to fire first. */
const HOLD_MILLIS = 450;
/** Delay (ms) before applying the `data-long-press="holding"` visual feedback state. */
const SHOW_MILLIS = 100;
/** Maximum pointer movement (px) tolerated during a long-press before cancelling. */
const SLOP = 10;
/** Window (ms) after pointer release during which the synthesized click event is suppressed. */
const CLICK_MILLIS = 100;

export interface LongPress {
  x: number;
  y: number;
  /** Active touch pointer ID while still pressed. */
  pointerId: number;
}

/**
 * Recognizes touch long-press gestures and invokes `fire`, suppressing the trailing click,
 * scroll, drag, and native context menu. Uses a timer because Safari does not fire `contextmenu`
 * on long-press, while also handling early `contextmenu` events on other browsers. Sets
 * `data-long-press="holding"` for `press-row` / `press-card` styling.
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
        // Cancel pending long-press if a second touch point begins (multi-touch gesture).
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

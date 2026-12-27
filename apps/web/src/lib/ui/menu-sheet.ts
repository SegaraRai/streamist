import { style } from "stillwind/svelte";
import type { Attachment } from "svelte/attachments";

import { closesSheet } from "./sheet-pull.ts";

const TOUCH = style.media("touch");

/** Returns whether action menus should render as bottom sheets (touch viewports). */
export function showsMenuSheets(): boolean {
  return matchMedia(TOUCH).matches;
}

/**
 * Adds backdrop-tap and swipe-down dismissal to bottom-sheet menu popovers. Blocks underlying
 * touches so neither dismissal taps nor horizontal swipes leak to the page or drawers beneath.
 */
export const menuSheet: Attachment<HTMLElement> = (node) => {
  let panel: HTMLElement | null = null;
  let startX = 0;
  let startY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocity = 0;
  let gesture: "pull" | "scroll" | null = null;

  const close = () => {
    (node.parentElement?.closest<HTMLElement>("[popover]") ?? node).hidePopover();
  };

  const tap = (event: MouseEvent) => {
    if (event.target === node && showsMenuSheets()) {
      close();
    }
  };

  const start = (event: TouchEvent) => {
    if (!showsMenuSheets()) {
      return;
    }
    // Prevent submenu sheet touches from bubbling to the parent menu sheet.
    event.stopPropagation();
    const touch = event.touches[0]!;
    const target = event.target;
    const found = node.querySelector<HTMLElement>(":scope > [data-menu-panel]");
    panel =
      event.touches.length === 1 && target instanceof Node && found?.contains(target)
        ? found
        : null;
    startX = touch.clientX;
    startY = lastY = touch.clientY;
    lastTime = event.timeStamp;
    velocity = 0;
    gesture = null;
  };

  const move = (event: TouchEvent) => {
    if (!showsMenuSheets()) {
      return;
    }
    event.stopPropagation();
    const touch = event.touches[0]!;
    const deltaY = touch.clientY - startY;
    if (panel && !gesture && Math.max(Math.abs(deltaY), Math.abs(touch.clientX - startX)) > 6) {
      gesture = deltaY > 0 && panel.scrollTop <= 0 ? "pull" : "scroll";
    }
    if (panel && gesture === "scroll" && panel.scrollHeight > panel.clientHeight) {
      return;
    }
    // Prevent unhandled touchmove from scrolling the background page.
    if (event.cancelable) {
      event.preventDefault();
    }
    if (panel && gesture === "pull") {
      const elapsed = Math.max(1, event.timeStamp - lastTime);
      velocity = velocity * 0.4 + ((touch.clientY - lastY) / elapsed) * 0.6;
      lastY = touch.clientY;
      lastTime = event.timeStamp;
      panel.dataset.pulled = "true";
      panel.style.setProperty("--menu-sheet-offset", `${String(Math.max(0, deltaY))}px`);
    }
  };

  const finish = (event: TouchEvent) => {
    if (!showsMenuSheets()) {
      return;
    }
    event.stopPropagation();
    if (panel && gesture === "pull") {
      delete panel.dataset.pulled;
      const offset = Math.max(0, lastY - startY);
      if (event.type === "touchend" && closesSheet(offset, velocity, panel.clientHeight)) {
        close();
      }
      // Clear inline drag offset so CSS transitions animate either dismissal or snap-back.
      panel.style.removeProperty("--menu-sheet-offset");
    }
    panel = null;
    gesture = null;
  };

  node.addEventListener("click", tap);
  node.addEventListener("touchstart", start, { passive: true });
  node.addEventListener("touchmove", move, { passive: false });
  node.addEventListener("touchend", finish);
  node.addEventListener("touchcancel", finish);
  return () => {
    node.removeEventListener("click", tap);
    node.removeEventListener("touchstart", start);
    node.removeEventListener("touchmove", move);
    node.removeEventListener("touchend", finish);
    node.removeEventListener("touchcancel", finish);
  };
};

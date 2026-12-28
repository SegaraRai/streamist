import type { Attachment } from "svelte/attachments";

import { platform } from "#platform/client";

import { onLongPress, type LongPress } from "./long-press.ts";

/** Viewport coordinates and optional anchor/pointer metadata for opening a context action menu. */
export interface MenuPoint {
  x: number;
  y: number;
  /** Trigger element to restore focus to when the menu closes. */
  source?: HTMLElement;
  /** Active touch pointer ID for pointer capture during long-press opening. */
  pointerId?: number;
}

const openEvent = "actionmenuopen";

/** Subscribes a menu host element to programmatic open requests dispatched by context-menu helpers. */
export function onActionMenuOpen(open: (point: MenuPoint) => void): Attachment<HTMLElement> {
  return (node) => {
    const listener = (event: Event) => {
      open((event as CustomEvent<MenuPoint>).detail);
    };
    node.addEventListener(openEvent, listener);
    return () => {
      node.removeEventListener(openEvent, listener);
    };
  };
}

/** Elements where long-press should preserve default browser or control behavior. */
const ownPressMenu = "input, textarea, select, [popover], dialog";

/** Elements where right-click should preserve the native browser context menu. */
const ownMenu = [
  ...(platform === "native" ? [] : ["a[href]:not([data-action-menu-link])"]),
  ownPressMenu,
].join(", ");

/** Returns whether the pointer coordinates fall inside the current text selection. */
export function isOverSelection({ clientX, clientY }: MouseEvent): boolean {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) {
    return false;
  }
  return [...selection.getRangeAt(0).getClientRects()].some(
    ({ left, right, top, bottom }) =>
      clientX >= left && clientX <= right && clientY >= top && clientY <= bottom,
  );
}

/**
 * Opens the descendant `[data-action-menu]` on right-click, context-menu key, or touch long-press.
 * Preserves native menus on form inputs, selected text, and browser links (except links marked
 * `data-action-menu-link` or on native platforms without tabs). Long-press ignores links.
 */
export const actionMenuOnContextMenu: Attachment<HTMLElement> = (node) => {
  const listener = (event: MouseEvent) => {
    const target = event.target;
    if (
      event.defaultPrevented ||
      !(target instanceof Element) ||
      !isPointerContextMenu(event) ||
      wantsBrowserMenu(event) ||
      target.closest(ownMenu) ||
      isOverSelection(event)
    ) {
      return;
    }
    const menu = node.querySelector("[data-action-menu]");
    if (!menu) {
      return;
    }
    event.preventDefault();
    openActionMenuAt(menu, event);
  };
  const stopLongPress = actionMenuOnLongPress((press) => {
    const menu = node.querySelector("[data-action-menu]");
    if (menu) {
      openActionMenuOnPress(menu, press);
    }
  })(node);
  node.addEventListener("contextmenu", listener);
  return () => {
    stopLongPress?.();
    node.removeEventListener("contextmenu", listener);
  };
};

/**
 * Triggers `open` on touch long-press, skipping form controls, draggable handles, and selectable text.
 */
export function actionMenuOnLongPress(open: (press: LongPress) => void): Attachment<HTMLElement> {
  return onLongPress((target) => {
    // Safari requires the prefixed webkitUserSelect property.
    // oxlint-disable-next-line typescript/no-deprecated
    const { userSelect, webkitUserSelect } = getComputedStyle(target);
    return (
      !target.closest(ownPressMenu) &&
      !target.closest('[draggable="true"]') &&
      (userSelect || webkitUserSelect) !== "text"
    );
  }, open);
}

/** Dispatches an open request for `menu` at the long-press touch coordinates. */
export function openActionMenuOnPress(menu: Element, { x, y, pointerId }: LongPress) {
  const detail: MenuPoint = {
    x,
    y,
    pointerId,
  };
  menu.dispatchEvent(
    new CustomEvent(openEvent, {
      detail,
    }),
  );
}

/** Returns true for mouse/keyboard contextmenu events (touch long-press is handled by `onLongPress`). */
export function isPointerContextMenu(event: MouseEvent) {
  return !(event instanceof PointerEvent && event.pointerType === "touch");
}

/**
 * Returns whether a right-click with Shift asks for the browser's own menu, as Firefox always
 * treats it. Shift+F10 is not a right-click, and the native app has no browser menu to show.
 */
export function wantsBrowserMenu(event: MouseEvent) {
  return platform !== "native" && event.button === 2 && event.shiftKey;
}

/** Dispatches an open request anchoring `menu` below `source`. */
export function openActionMenuFrom(menu: Element, source: HTMLElement) {
  const { left, bottom } = source.getBoundingClientRect();
  const detail: MenuPoint = { x: left, y: bottom + 4, source };
  menu.dispatchEvent(new CustomEvent(openEvent, { detail }));
}

/** Dispatches an open request for `menu` at the context-menu event coordinates after button release. */
export function openActionMenuAt(menu: Element, event: MouseEvent) {
  const detail: MenuPoint = { x: event.clientX, y: event.clientY };
  const open = () => {
    menu.dispatchEvent(new CustomEvent(openEvent, { detail }));
  };
  if (event.buttons) {
    // macOS and Linux fire `contextmenu` on button down; defer until `pointerup` so release does not close it.
    addEventListener(
      "pointerup",
      () => {
        setTimeout(open);
      },
      { once: true },
    );
  } else {
    open();
  }
}

import type { Attachment } from "svelte/attachments";

import { platform } from "#platform/client";

import { onLongPress, type LongPress } from "./long-press.ts";

/** Where an action menu opens instead of at its button, in viewport coordinates. */
export interface MenuPoint {
  x: number;
  y: number;
  /** The control the menu belongs to, which takes the focus back when it closes. */
  source?: HTMLElement;
  /** The finger that opens it and is still down. */
  pointerId?: number;
}

const openEvent = "actionmenuopen";

/** Listens for the request that `actionMenuOnContextMenu` sends to the menu inside its node. */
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

/** What a long press leaves to the browser, or to its own menu. */
const ownPressMenu = "input, textarea, select, [popover], dialog";

/** What a right click leaves to them. */
const ownMenu = [
  ...(platform === "native" ? [] : ["a[href]:not([data-action-menu-link])"]),
  ownPressMenu,
].join(", ");

/** Whether the pointer is over text that is selected, which a right click then offers to copy. */
function isOverSelection({ clientX, clientY }: MouseEvent): boolean {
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
 * Opens the action menu inside the node at the pointer on a right click or the menu key, and on a
 * long press. Fields and selected text keep the browser's own menu. Links keep it in a browser,
 * which opens them in a new tab; an app has no tabs. A link that covers most of the node gives it
 * up with `data-action-menu-link`, and all do for a long press: a finger does not aim between them.
 */
export const actionMenuOnContextMenu: Attachment<HTMLElement> = (node) => {
  const listener = (event: MouseEvent) => {
    const target = event.target;
    if (
      event.defaultPrevented ||
      !(target instanceof Element) ||
      !isPointerContextMenu(event) ||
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
 * Calls `open` on a long press where an action menu is to open. A handle keeps it for dragging, and
 * text that can be selected for its selection.
 */
export function actionMenuOnLongPress(open: (press: LongPress) => void): Attachment<HTMLElement> {
  return onLongPress((target) => {
    // Safari knows only the prefixed property.
    // oxlint-disable-next-line typescript/no-deprecated
    const { userSelect, webkitUserSelect } = getComputedStyle(target);
    return (
      !target.closest(ownPressMenu) &&
      !target.closest('[draggable="true"]') &&
      (userSelect || webkitUserSelect) !== "text"
    );
  }, open);
}

/** Opens an action menu where a finger rests. */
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

/** Whether a context menu event comes from a pointer or key: `onLongPress` takes those of touch. */
export function isPointerContextMenu(event: MouseEvent) {
  return !(event instanceof PointerEvent && event.pointerType === "touch");
}

/** Opens an action menu below a control, as a menu button does. */
export function openActionMenuFrom(menu: Element, source: HTMLElement) {
  const { left, bottom } = source.getBoundingClientRect();
  const detail: MenuPoint = { x: left, y: bottom + 4, source };
  menu.dispatchEvent(new CustomEvent(openEvent, { detail }));
}

/** Opens an action menu at the pointer of a context menu event, once the button is released. */
export function openActionMenuAt(menu: Element, event: MouseEvent) {
  const detail: MenuPoint = { x: event.clientX, y: event.clientY };
  const open = () => {
    menu.dispatchEvent(new CustomEvent(openEvent, { detail }));
  };
  if (event.buttons) {
    // macOS and Linux send this while the button is down; its release would close the menu again.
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

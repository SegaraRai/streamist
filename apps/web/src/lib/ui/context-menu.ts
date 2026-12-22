import type { Attachment } from "svelte/attachments";

import { platform } from "#platform/client";

/** Where an action menu opens instead of at its button, in viewport coordinates. */
export interface MenuPoint {
  x: number;
  y: number;
  /** The control the menu belongs to, which takes the focus back when it closes. */
  source?: HTMLElement;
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

/** What a right click leaves to the browser, or to its own menu. */
const ownMenu = [
  ...(platform === "native" ? [] : ["a[href]"]),
  "input, textarea, select, [popover], dialog",
].join(", ");

/**
 * Opens the action menu inside the node at the pointer on a right click or the menu key. Fields
 * keep the browser's own menu, and so does touch, where a long press starts other gestures. Links
 * keep it in a browser, which opens them in a new tab; an app has no tabs.
 */
export const actionMenuOnContextMenu: Attachment<HTMLElement> = (node) => {
  const listener = (event: MouseEvent) => {
    const target = event.target;
    if (
      event.defaultPrevented ||
      !(target instanceof Element) ||
      !isPointerContextMenu(event) ||
      target.closest(ownMenu)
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
  node.addEventListener("contextmenu", listener);
  return () => {
    node.removeEventListener("contextmenu", listener);
  };
};

/** Whether a context menu event may open an action menu: touch keeps its long press for gestures. */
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

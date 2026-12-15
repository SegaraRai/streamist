/** Where an action menu opens instead of at its button, in viewport coordinates. */
export interface MenuPoint {
  x: number;
  y: number;
}

const openEvent = "actionmenuopen";

/** Listens for the request that `actionMenuOnContextMenu` sends to the menu inside its node. */
export function onActionMenuOpen(node: HTMLElement, open: (point: MenuPoint) => void) {
  const listener = (event: Event) => {
    open((event as CustomEvent<MenuPoint>).detail);
  };
  node.addEventListener(openEvent, listener);
  return {
    destroy: () => {
      node.removeEventListener(openEvent, listener);
    },
  };
}

/**
 * Opens the action menu inside the node at the pointer on a right click or the menu key. Links and
 * fields keep the browser's own menu, and so does touch, where a long press starts other gestures.
 */
export function actionMenuOnContextMenu(node: HTMLElement) {
  const listener = (event: MouseEvent) => {
    const target = event.target;
    if (
      event.defaultPrevented ||
      !(target instanceof Element) ||
      (event instanceof PointerEvent && event.pointerType === "touch") ||
      target.closest("a[href], input, textarea, select, [popover], dialog")
    ) {
      return;
    }
    const menu = node.querySelector("[data-action-menu]");
    if (!menu) {
      return;
    }
    event.preventDefault();
    const detail: MenuPoint = { x: event.clientX, y: event.clientY };
    const open = () => {
      menu.dispatchEvent(new CustomEvent(openEvent, { detail }));
    };
    if (event.buttons) {
      // macOS and Linux send this while the button is down; its release would close the menu again.
      addEventListener("pointerup", () => setTimeout(open), { once: true });
    } else {
      open();
    }
  };
  node.addEventListener("contextmenu", listener);
  return {
    destroy: () => {
      node.removeEventListener("contextmenu", listener);
    },
  };
}

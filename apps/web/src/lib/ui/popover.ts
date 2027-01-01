import type { Attachment } from "svelte/attachments";

/** Present in a menu while some of its items are still loading (`MenuLoading`). */
const LOADING_SELECTOR = "[data-menu-loading]";

/** Returns direct interactive items of `menu`, excluding items inside nested submenus. */
function menuItems(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>("button:enabled, a[href]")].filter(
    // Exclude touch-only submenu back buttons (`popovertargetaction`).
    (item) => item.closest("[popover]") === menu && !item.hasAttribute("popovertargetaction"),
  );
}

/**
 * Focuses the first item of `menu`. If items are still loading, focuses the first one again once they
 * are there, unless the user has moved the focus or closed the menu by then.
 */
function focusFirstItem(menu: HTMLElement): void {
  menuItems(menu)[0]?.focus();
  if (!menu.querySelector(LOADING_SELECTOR)) {
    return;
  }

  // Without any item yet, this is still the item of the parent menu.
  const placed = document.activeElement;
  const observer = new MutationObserver(() => {
    if (menu.querySelector(LOADING_SELECTOR)) {
      return;
    }
    cleanup();
    if (menu.matches(":popover-open") && document.activeElement === placed) {
      menuItems(menu)[0]?.focus();
    }
  });

  function cleanup(): void {
    observer.disconnect();
    menu.removeEventListener("beforetoggle", cleanup);
  }

  menu.addEventListener("beforetoggle", cleanup);
  observer.observe(menu, {
    childList: true,
    subtree: true,
  });
}

/**
 * Adds menu behavior to a popover: closes on item activation, supports arrow-key and submenu
 * navigation, moves focus into the menu when opened via keyboard, dispatches `aria-keyshortcuts`
 * mnemonics while open, and closes on outside right-click.
 */
export const menuPopover: Attachment<HTMLElement> = (node) => {
  // Hide the popover in capture phase before the item's click handler runs so focus returns to the
  // trigger first; any dialog opened by the item will then restore focus to the trigger.
  const closeOnAction = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) {
      return;
    }
    const action = event.target.closest("button, a[href]");
    if (!action || action.hasAttribute("popovertarget")) {
      return;
    }
    node.hidePopover();
  };

  const chooseByKey = (event: KeyboardEvent) => {
    const { target } = event;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (target instanceof HTMLElement && target.matches("input, select, textarea")) ||
      // Ignore mnemonics while focus is inside an open nested submenu popover.
      (target instanceof Element && node.contains(target) && target.closest("[popover]") !== node)
    ) {
      return;
    }
    const key = event.key.toLowerCase();
    const item = [...node.querySelectorAll<HTMLElement>("[aria-keyshortcuts]")].find(
      (candidate) =>
        candidate.closest("[popover]") === node &&
        !candidate.matches(":disabled, [aria-disabled=true]") &&
        candidate.getAttribute("aria-keyshortcuts")?.toLowerCase() === key,
    );
    if (item) {
      event.preventDefault();
      // For submenu triggers, open the submenu and focus its first item (matching ArrowRight).
      const submenu = document.getElementById(item.getAttribute("popovertarget") ?? "");
      if (submenu) {
        if (!submenu.matches(":popover-open")) {
          submenu.showPopover({
            source: item,
          });
        }
        focusFirstItem(submenu);
      } else {
        item.click();
      }
    }
  };

  // Dismiss the open popover on outside right-click in capture phase so the new context menu does
  // not stack on top of this one.
  const makeWayForContextMenu = (event: MouseEvent) => {
    // Ignore touch contextmenu events fired by the long-press that just opened this menu.
    const touch = event instanceof PointerEvent && event.pointerType === "touch";
    if (touch || (event.target instanceof Node && node.contains(event.target))) {
      event.preventDefault();
    } else {
      node.hidePopover();
    }
  };

  const listenWhileOpen = (event: ToggleEvent) => {
    if (event.target !== node) {
      return;
    }
    // Only the outermost menu registers the global contextmenu dismissal listener.
    const outermost = !node.parentElement?.closest("[popover]");
    if (event.newState === "open") {
      document.addEventListener("keydown", chooseByKey);
      if (outermost) {
        window.addEventListener("contextmenu", makeWayForContextMenu, { capture: true });
      }
    } else {
      document.removeEventListener("keydown", chooseByKey);
      window.removeEventListener("contextmenu", makeWayForContextMenu, { capture: true });
    }
  };

  const takeFocus = (event: ToggleEvent) => {
    const focused = document.activeElement;
    if (
      event.target === node &&
      event.newState === "open" &&
      focused?.matches(":focus-visible") &&
      // Do not steal focus when a submenu opens via mouse hover while the parent menu is focused.
      (focused.getAttribute("popovertarget") === node.id || !focused.closest("[popover]"))
    ) {
      focusFirstItem(node);
    }
  };

  const walk = (event: KeyboardEvent) => {
    const { target } = event;
    if (
      event.defaultPrevented ||
      !(target instanceof HTMLElement) ||
      target.closest("[popover]") !== node ||
      target.matches("input, select, textarea")
    ) {
      return;
    }
    const items = menuItems(node);
    const index = items.indexOf(target);
    let next: HTMLElement | null | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = items[(index + 1) % items.length];
        break;
      case "ArrowUp":
        next = items.at(index <= 0 ? -1 : index - 1);
        break;
      case "Home":
        next = items[0];
        break;
      case "End":
        next = items.at(-1);
        break;
      case "ArrowRight": {
        const submenu = document.getElementById(target.getAttribute("popovertarget") ?? "");
        if (submenu) {
          event.preventDefault();
          if (!submenu.matches(":popover-open")) {
            submenu.showPopover({ source: target });
          }
          focusFirstItem(submenu);
        }
        return;
      }
      case "ArrowLeft": {
        const parent = document.querySelector<HTMLElement>(
          `[popover] [popovertarget="${CSS.escape(node.id)}"]`,
        );
        if (parent) {
          event.preventDefault();
          node.hidePopover();
          parent.focus();
        }
        return;
      }
    }
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  node.addEventListener("click", closeOnAction, { capture: true });
  node.addEventListener("toggle", takeFocus);
  node.addEventListener("toggle", listenWhileOpen);
  node.addEventListener("keydown", walk);
  return () => {
    window.removeEventListener("contextmenu", makeWayForContextMenu, { capture: true });
    document.removeEventListener("keydown", chooseByKey);
    node.removeEventListener("click", closeOnAction, { capture: true });
    node.removeEventListener("toggle", takeFocus);
    node.removeEventListener("toggle", listenWhileOpen);
    node.removeEventListener("keydown", walk);
  };
};

/**
 * Closes the topmost open menu (submenu first), or else the topmost dialog, which may ask about
 * unsaved changes instead. Returns whether one was open. A dialog that opens closes all menus, so
 * an open menu is always above the dialogs.
 */
export function closeMenuOrDialog(): boolean {
  const menu = [...document.querySelectorAll<HTMLElement>('[popover="auto"]:popover-open')].at(-1);
  if (menu) {
    menu.hidePopover();
    return true;
  }
  const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")].at(-1);
  dialog?.requestClose();
  return dialog !== undefined;
}

/**
 * Closes all open menus and dialogs. Returns false if a dialog stays open, because it asks about
 * unsaved changes.
 */
export function closeMenusAndDialogs(): boolean {
  const count = () =>
    document.querySelectorAll('[popover="auto"]:popover-open, dialog:modal').length;
  let open = count();
  while (open > 0) {
    closeMenuOrDialog();
    const left = count();
    if (left >= open) {
      return false;
    }
    open = left;
  }
  return true;
}

export const closeDialogOnBackdrop: Attachment<HTMLDialogElement> = (node) => {
  const close = (event: MouseEvent) => {
    const bounds = node.getBoundingClientRect();
    if (
      event.target === node &&
      (event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom)
    ) {
      node.close();
    }
  };

  node.addEventListener("click", close);
  return () => {
    node.removeEventListener("click", close);
  };
};

/** The items of a menu, without those of its submenus. */
function menuItems(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>("button:enabled, a[href]")].filter(
    (item) => item.closest("[popover]") === menu,
  );
}

function focusFirstItem(menu: HTMLElement) {
  menuItems(menu)[0]?.focus();
}

/**
 * Makes a popover act as a menu: choosing something closes it, arrow keys walk its items, and
 * right and left go into a submenu and back. Opened from the keyboard, it takes the focus. While
 * it is open, the key an item names in `aria-keyshortcuts` chooses it, however the menu opened.
 */
export function menuPopover(node: HTMLElement): { destroy(): void } {
  // Closes before the item acts, which hands the focus back: a dialog that the item opens then
  // returns it to where the menu was opened rather than to an item that is gone.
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
      // With a submenu open and focused, its keys are its own, not those of the menu behind it.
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
      // A submenu's key opens it with the focus on its first item, as the right arrow does.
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

  const listenForKeys = (event: ToggleEvent) => {
    if (event.target !== node) {
      return;
    }
    if (event.newState === "open") {
      document.addEventListener("keydown", chooseByKey);
    } else {
      document.removeEventListener("keydown", chooseByKey);
    }
  };

  const takeFocus = (event: ToggleEvent) => {
    const focused = document.activeElement;
    if (
      event.target === node &&
      event.newState === "open" &&
      focused?.matches(":focus-visible") &&
      // A submenu that opened under the mouse leaves the focus in the menu it belongs to.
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
  node.addEventListener("toggle", listenForKeys);
  node.addEventListener("keydown", walk);
  return {
    destroy: () => {
      node.removeEventListener("click", closeOnAction, { capture: true });
      node.removeEventListener("toggle", takeFocus);
      node.removeEventListener("toggle", listenForKeys);
      document.removeEventListener("keydown", chooseByKey);
      node.removeEventListener("keydown", walk);
    },
  };
}

export function closeDialogOnBackdrop(node: HTMLDialogElement): { destroy(): void } {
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
  return {
    destroy: () => {
      node.removeEventListener("click", close);
    },
  };
}

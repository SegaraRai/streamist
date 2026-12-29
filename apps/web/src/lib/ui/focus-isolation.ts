import type { Attachment } from "svelte/attachments";

/**
 * Traps focus within a non-modal full-screen overlay by marking all ancestor siblings `inert`
 * while `active`, and restores focus to the previously focused element on cleanup. Window-level
 * keyboard shortcuts continue to work.
 *
 * Siblings with `data-inert-managed` manage their own `inert` attribute and are skipped here to
 * avoid conflicting updates. Dialogs are skipped too: they take no focus while closed, and one that
 * opens above the overlay must be usable.
 */
export function isolateFocus(active: boolean): Attachment<HTMLElement> {
  return (node) => {
    if (!active) {
      return undefined;
    }
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const madeInert: HTMLElement[] = [];
    for (let element: HTMLElement = node; element.parentElement;) {
      const parent: HTMLElement = element.parentElement;
      for (const sibling of parent.children) {
        if (
          sibling !== element &&
          sibling instanceof HTMLElement &&
          !(sibling instanceof HTMLDialogElement) &&
          !sibling.inert &&
          !sibling.hasAttribute("data-inert-managed")
        ) {
          sibling.inert = true;
          madeInert.push(sibling);
        }
      }
      element = parent;
    }
    if (!node.contains(document.activeElement)) {
      node.focus({
        preventScroll: true,
      });
    }
    return () => {
      for (const element of madeInert) {
        element.inert = false;
      }
      if (previous?.isConnected && !node.contains(previous)) {
        previous.focus({
          preventScroll: true,
        });
      }
    };
  };
}

/** Inputs a person types text into; a checkbox or a slider has nothing to copy or paste. */
const TEXT_FIELD =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="file"], [type="color"], [type="image"], [type="hidden"])';

/**
 * Whether a right click keeps the web view's own menu: only on a text field, or over selected
 * text, where it offers copy and paste. Elsewhere it would offer browser actions, such as Back
 * or Inspect, that make no sense in an app.
 */
export function keepsSystemContextMenu(
  target: EventTarget | null,
  selection: Pick<Selection, "isCollapsed" | "toString"> | null,
): boolean {
  // An element, or another target such as the document, which is no text field.
  const element = target as Partial<Pick<Element, "closest">> | null;
  if (typeof element?.closest === "function" && element.closest(TEXT_FIELD)) {
    return true;
  }
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
}

/**
 * Hides the web view's context menu where {@link keepsSystemContextMenu} says so. It listens last,
 * so the app's own menus, which cancel the event themselves, still open.
 */
export function installContextMenuFilter(): void {
  window.addEventListener("contextmenu", (event) => {
    if (!event.defaultPrevented && !keepsSystemContextMenu(event.target, getSelection())) {
      event.preventDefault();
    }
  });
}

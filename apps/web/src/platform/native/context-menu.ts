/** Selector for text-editable inputs where native copy/paste/spellcheck menus are useful. */
const TEXT_FIELD =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="file"], [type="color"], [type="image"], [type="hidden"])';

/**
 * Determines the fallback right-click menu when no app menu handles the event: allow the native
 * WebView menu on text fields (paste, undo, spellcheck), show a Copy menu when text is selected,
 * or suppress the default browser context menu elsewhere.
 */
export function contextMenuFor(
  target: EventTarget | null,
  selection: Pick<Selection, "isCollapsed" | "toString"> | null,
): { kind: "system" } | { kind: "copy"; text: string } | { kind: "none" } {
  // Target may be an Element or a non-element EventTarget (e.g. Document).
  const element = target as Partial<Pick<Element, "closest">> | null;
  if (typeof element?.closest === "function" && element.closest(TEXT_FIELD)) {
    return { kind: "system" };
  }
  const text = selection && !selection.isCollapsed ? selection.toString() : "";
  return text.trim() ? { kind: "copy", text } : { kind: "none" };
}

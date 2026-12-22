/** Inputs a person types text into; a checkbox or a slider has nothing to copy or paste. */
const TEXT_FIELD =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="file"], [type="color"], [type="image"], [type="hidden"])';

/**
 * What a right click shows where the app has no menu of its own: the web view's menu on a text
 * field, which pastes, undoes and corrects spelling; a menu that copies the selected text; or
 * nothing, as the web view would offer browser actions that make no sense in an app.
 */
export function contextMenuFor(
  target: EventTarget | null,
  selection: Pick<Selection, "isCollapsed" | "toString"> | null,
): { kind: "system" } | { kind: "copy"; text: string } | { kind: "none" } {
  // An element, or another target such as the document, which is no text field.
  const element = target as Partial<Pick<Element, "closest">> | null;
  if (typeof element?.closest === "function" && element.closest(TEXT_FIELD)) {
    return { kind: "system" };
  }
  const text = selection && !selection.isCollapsed ? selection.toString() : "";
  return text.trim() ? { kind: "copy", text } : { kind: "none" };
}

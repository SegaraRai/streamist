/**
 * What shows a tooltip: an icon that only names itself to assistive technology, or text that may be
 * cut off.
 */
const TARGET =
  ':is(button, [role="button"], [role="img"])[aria-label], [data-tooltip], [data-tooltip-if-cut]';

/** Whether a menu that this control opens is open, and a tooltip would lie over it. */
function hasOpenMenu(element: Element) {
  return (
    element.getAttribute("aria-expanded") === "true" ||
    Boolean((element as HTMLButtonElement).popoverTargetElement?.matches(":popover-open"))
  );
}

/** Whether truncation or a line clamp hides part of the element's text. */
function isCut(element: Element) {
  return element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;
}

/**
 * The element a tooltip is for, and its text, or nothing where a tooltip would only repeat. An empty
 * `data-tooltip` asks for none, and `data-tooltip-if-cut` for the element's own text while part of it
 * is cut off.
 */
export function tooltipTarget(
  node: Pick<Element, "closest"> | null,
): { element: Element; text: string } | null {
  const element = node?.closest(TARGET);
  if (!element || element.hasAttribute("title") || hasOpenMenu(element)) {
    return null;
  }
  const content = element.textContent?.trim() ?? "";
  if (element.hasAttribute("data-tooltip-if-cut")) {
    if (!content || !isCut(element)) {
      return null;
    }
    return {
      element,
      text: content,
    };
  }
  const text = element.getAttribute("data-tooltip") ?? element.getAttribute("aria-label") ?? "";
  // A control that shows its name already needs none.
  const named = !element.hasAttribute("data-tooltip") && content;
  if (!text.trim() || named) {
    return null;
  }
  return {
    element,
    text,
  };
}

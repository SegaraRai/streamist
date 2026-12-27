/** Selector matching tooltip candidates: icon-only labeled controls, explicit `data-tooltip`, or truncated text. */
const TARGET =
  ':is(button, [role="button"], [role="img"])[aria-label], [data-tooltip], [data-tooltip-if-cut]';

/** Returns whether `element` currently has an expanded menu or open popover that a tooltip would overlap. */
function hasOpenMenu(element: Element) {
  return (
    element.getAttribute("aria-expanded") === "true" ||
    Boolean((element as HTMLButtonElement).popoverTargetElement?.matches(":popover-open"))
  );
}

/** Returns whether `element`'s text is truncated horizontally or vertically. */
function isCut(element: Element) {
  return element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;
}

/**
 * Resolves the tooltip target element and text for `node`, or null if no tooltip should display.
 * An empty `data-tooltip` suppresses tooltips; `data-tooltip-if-cut` displays text only when truncated.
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
  // Skip aria-label tooltips on controls that already render visible text.
  const named = !element.hasAttribute("data-tooltip") && content;
  if (!text.trim() || named) {
    return null;
  }
  return {
    element,
    text,
  };
}

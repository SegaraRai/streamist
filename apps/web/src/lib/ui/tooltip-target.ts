/** What shows a tooltip: an icon that only names itself to assistive technology. */
const TARGET = ':is(button, [role="button"], [role="img"])[aria-label], [data-tooltip]';

/**
 * The element a tooltip is for, and its text, or nothing where a tooltip would only repeat. An empty
 * `data-tooltip` asks for none.
 */
export function tooltipTarget(
  node: Pick<Element, "closest"> | null,
): { element: Element; text: string } | null {
  const element = node?.closest(TARGET);
  if (
    !element ||
    element.hasAttribute("title") ||
    element.getAttribute("aria-expanded") === "true"
  ) {
    return null;
  }
  const text = element.getAttribute("data-tooltip") ?? element.getAttribute("aria-label") ?? "";
  // A control that shows its name already needs none.
  const named = !element.hasAttribute("data-tooltip") && element.textContent?.trim();
  return text.trim() && !named
    ? {
        element,
        text,
      }
    : null;
}

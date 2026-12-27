/**
 * Returns the history delta (-1 or 1) for a navigation shortcut, or null. Needed because the
 * Windows host disables WebView2 browser shortcuts (including print, reload, and history keys).
 */
export function historyStep(
  event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
): -1 | 1 | null {
  if (event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  switch (event.key) {
    case "BrowserBack":
      return -1;
    case "BrowserForward":
      return 1;
    case "ArrowLeft":
      return event.altKey ? -1 : null;
    case "ArrowRight":
      return event.altKey ? 1 : null;
    default:
      return null;
  }
}

/** Installs keydown listeners for back/forward navigation unless already handled by the page. */
export function installHistoryKeys(): void {
  window.addEventListener("keydown", (event) => {
    const step = event.defaultPrevented ? null : historyStep(event);
    if (step) {
      event.preventDefault();
      history.go(step);
    }
  });
}

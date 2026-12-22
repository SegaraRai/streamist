/**
 * The step in the history that a key asks for, or null. The Windows host turns the web view's
 * browser keys off, printing and reloading among them, and these go with them.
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

/** Goes back and forward by key, unless the page used the key itself. */
export function installHistoryKeys(): void {
  window.addEventListener("keydown", (event) => {
    const step = event.defaultPrevented ? null : historyStep(event);
    if (step) {
      event.preventDefault();
      history.go(step);
    }
  });
}

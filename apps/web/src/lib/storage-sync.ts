/**
 * Calls `changed` when another tab of this browser changes one of these localStorage keys, so that
 * a setting chosen in one tab applies in all of them. A tab's own writes are not reported back to
 * it, as the `storage` event never fires in the tab that wrote. Returns the function that stops.
 */
export function watchStorage(
  keys: string | readonly string[],
  changed: (key: string | null) => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const watched = new Set(typeof keys === "string" ? [keys] : keys);
  const listener = (event: StorageEvent) => {
    // A null key is `localStorage.clear()`, which changes every key.
    if (event.storageArea === localStorage && (event.key === null || watched.has(event.key))) {
      changed(event.key);
    }
  };
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener("storage", listener);
  };
}

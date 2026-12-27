/**
 * Invokes `changed` whenever another browser tab modifies any of the watched localStorage keys.
 * Writes from the current tab are ignored (the `storage` event only fires in other tabs).
 * Returns an unsubscribe function.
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
    // A null event key indicates `localStorage.clear()`, affecting all keys.
    if (event.storageArea === localStorage && (event.key === null || watched.has(event.key))) {
      changed(event.key);
    }
  };
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener("storage", listener);
  };
}

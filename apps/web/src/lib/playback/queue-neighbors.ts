/**
 * Returns the entries immediately before and after the current track, using the same projected
 * upcoming list as the Up next queue so swipe previews and artwork prefetch match what skips next.
 */
export function queueNeighbors<T>(
  queue: readonly T[],
  currentIndex: number,
  upcoming: readonly T[],
) {
  if (currentIndex < 0 || currentIndex >= queue.length) {
    return {
      previous: null,
      next: null,
    };
  }
  return {
    previous: queue[currentIndex - 1] ?? null,
    next: upcoming[0] ?? null,
  };
}

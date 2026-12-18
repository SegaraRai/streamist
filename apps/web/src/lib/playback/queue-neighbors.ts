/**
 * The entries that "Previous" and "Next" lead to. Previous stops at the first entry; Next goes on
 * from the last one only while the queue repeats in order, since a shuffled queue reshuffles.
 */
export function queueNeighbors<T>(
  queue: readonly T[],
  currentIndex: number,
  options: { repeat: "off" | "all" | "one"; shuffle: boolean },
): { previous: T | null; next: T | null } {
  if (currentIndex < 0 || currentIndex >= queue.length) {
    return { previous: null, next: null };
  }
  const last = currentIndex === queue.length - 1;
  const wraps = options.repeat === "all" && !options.shuffle && queue.length > 1;
  return {
    previous: queue[currentIndex - 1] ?? null,
    next: last ? (wraps ? (queue[0] ?? null) : null) : (queue[currentIndex + 1] ?? null),
  };
}

/**
 * The tracks that "Previous" and "Next" lead to. Both go around the queue as the buttons do: back
 * from the first track always, on from the last one only while repeating.
 */
export function queueNeighbors<T extends { id: string }>(
  queue: readonly T[],
  currentId: string | undefined,
  repeat: "off" | "all" | "one",
): { previous: T | null; next: T | null } {
  const index = queue.findIndex(({ id }) => id === currentId);
  if (index < 0 || queue.length < 2) {
    return {
      previous: null,
      next: null,
    };
  }
  const last = index === queue.length - 1;
  return {
    previous: queue[(index - 1 + queue.length) % queue.length],
    next: last && repeat === "off" ? null : queue[(index + 1) % queue.length],
  };
}

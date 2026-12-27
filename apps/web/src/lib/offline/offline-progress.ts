export interface OfflineProgress {
  done: number;
  total: number;
}

/**
 * Updates batch download progress as tracks complete or additional tracks are queued, returning
 * null once no tracks remain in the queue.
 */
export function nextProgress(
  previous: OfflineProgress | null,
  waiting: number,
): OfflineProgress | null {
  if (waiting === 0) {
    return null;
  }
  const before = previous ? previous.total - previous.done : 0;
  const total = (previous?.total ?? 0) + Math.max(0, waiting - before);
  return { done: total - waiting, total };
}

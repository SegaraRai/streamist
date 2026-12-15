export interface OfflineProgress {
  done: number;
  total: number;
}

/**
 * The progress of the current batch, which grows with each track chosen while it runs and is over
 * when nothing waits.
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

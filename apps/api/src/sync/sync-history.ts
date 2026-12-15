/** The most revisions one sync answers as a delta. A client further behind gets a snapshot. */
export const SYNC_DELTA_LIMIT = 1_000;

export function hasCompleteSyncHistory(
  events: readonly { revision: number }[],
  afterRevision: number,
  currentRevision: number,
): boolean {
  if (currentRevision <= afterRevision) {
    return true;
  }
  if (events.length !== currentRevision - afterRevision) {
    return false;
  }
  return events.every(({ revision }, index) => revision === afterRevision + index + 1);
}

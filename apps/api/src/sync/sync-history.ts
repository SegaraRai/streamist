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

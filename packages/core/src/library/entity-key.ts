/** Composite string key uniquely identifying any library entity across types. */
export type EntityKey = `${string}:${string}`;

/**
 * Formats a composite entity lookup key (`<entityType>:<id>`).
 *
 * Do not change this format: client local stores and SQL query sandbox fingerprints key records
 * by this string, so changing it would prevent existing records from being updated or deleted.
 */
export function entityKey(entityType: string, id: string): EntityKey {
  return `${entityType}:${id}`;
}

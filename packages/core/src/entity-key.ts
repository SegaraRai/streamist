/** One string for any entity of a library, whatever its type. */
export type EntityKey = `${string}:${string}`;

/**
 * The key of an entity, to look it up by among entities of every type.
 *
 * Do not change its form: devices keep their copy of the library under these keys, and the query
 * sandbox its fingerprints, so entities stored under others would be neither replaced nor deleted.
 */
export function entityKey(entityType: string, id: string): EntityKey {
  return `${entityType}:${id}`;
}

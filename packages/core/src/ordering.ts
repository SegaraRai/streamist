/** Locale-independent lexicographical string comparison for deterministic cross-device ordering. */
export function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export type ReorderRequest<T extends string> = Readonly<{
  itemId: T;
  beforeId?: T | undefined;
  afterId?: T | undefined;
}>;

export class InvalidOrderError extends Error {
  override readonly name = "InvalidOrderError";
}

export function assertUniqueOrder<T extends string>(
  items: readonly T[],
): asserts items is readonly T[] {
  if (new Set(items).size !== items.length) {
    throw new InvalidOrderError("Order contains duplicate IDs");
  }
}

export function reorder<T extends string>(current: readonly T[], request: ReorderRequest<T>): T[] {
  assertUniqueOrder(current);
  if (!current.includes(request.itemId)) {
    throw new InvalidOrderError(`Unknown item: ${request.itemId}`);
  }
  if (request.beforeId !== undefined && request.afterId !== undefined) {
    throw new InvalidOrderError("Specify either beforeId or afterId, not both");
  }

  const remaining = current.filter((id) => id !== request.itemId);
  const anchor = request.beforeId ?? request.afterId;
  if (anchor === request.itemId) {
    return [...current];
  }
  if (anchor !== undefined && !remaining.includes(anchor)) {
    throw new InvalidOrderError(`Unknown anchor: ${anchor}`);
  }

  const index =
    request.beforeId !== undefined
      ? remaining.indexOf(request.beforeId)
      : request.afterId !== undefined
        ? remaining.indexOf(request.afterId) + 1
        : remaining.length;
  return [...remaining.slice(0, index), request.itemId, ...remaining.slice(index)];
}

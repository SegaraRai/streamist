/** The first `count` items in order, without sorting the rest. */
export function first<T>(
  items: readonly T[],
  count: number,
  compare: (left: T, right: T) => number,
): T[] {
  if (count <= 0) {
    return [];
  }
  const kept: T[] = [];
  for (const item of items) {
    if (kept.length === count && compare(item, kept.at(-1)!) >= 0) {
      continue;
    }
    const position = kept.findIndex((other) => compare(item, other) < 0);
    kept.splice(position < 0 ? kept.length : position, 0, item);
    if (kept.length > count) {
      kept.pop();
    }
  }
  return kept;
}

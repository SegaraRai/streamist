interface OrderedImage {
  id: string;
  name: string;
  role: string | null;
  createdAt: string;
}

const roleRank: Record<string, number> = { artwork: 0, heroBackground: 1 };
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Images with a role first, then by name, then oldest first. `nameOf` gives the name to sort by,
 * which may be an older one, so that a renamed image stays where it is until the page is reloaded.
 */
export function sortImages<T extends OrderedImage>(
  images: readonly T[],
  nameOf: (image: T) => string = (image) => image.name,
): T[] {
  return images.toSorted(
    (left, right) =>
      (roleRank[left.role ?? ""] ?? 2) - (roleRank[right.role ?? ""] ?? 2) ||
      collator.compare(nameOf(left), nameOf(right)) ||
      left.createdAt.localeCompare(right.createdAt) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
}

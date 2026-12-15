interface OrderedImage {
  id: string;
  name: string;
  role: string | null;
  createdAt: string;
}

const roleRank: Record<string, number> = {
  artwork: 0,
  heroBackground: 1,
};

const ROLE_RANK_OTHER = 2;

/**
 * Compares names without case, and the numbers in them by value. The order must be the same where
 * the page is rendered and where it is shown, and the native app's engine has no `Intl.Collator`.
 */
function compareNames(left: string, right: string): number {
  const parts = (name: string) => name.normalize("NFKC").toLowerCase().split(/(\d+)/u);
  const others = parts(right);
  for (const [index, part] of parts(left).entries()) {
    const other = others[index];
    if (other === undefined) {
      return 1;
    }
    // Every second part is a number.
    const difference = index % 2 === 1 ? Number(part) - Number(other) : 0;
    if (difference !== 0) {
      return difference;
    }
    if (index % 2 === 0 && part !== other) {
      return part < other ? -1 : 1;
    }
  }
  return others.length > parts(left).length ? -1 : 0;
}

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
      (roleRank[left.role ?? ""] ?? ROLE_RANK_OTHER) -
        (roleRank[right.role ?? ""] ?? ROLE_RANK_OTHER) ||
      compareNames(nameOf(left), nameOf(right)) ||
      left.createdAt.localeCompare(right.createdAt) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
}

import { compareIds } from "@streamist/core/ordering";
import { compareNames } from "@streamist/core/text";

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
      compareIds(left.id, right.id),
  );
}

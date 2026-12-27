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
 * Sorts images with assigned roles first (`artwork`, then `heroBackground`), then by name,
 * creation time, and ID. `nameOf` can supply a snapshotted name so renamed images stay in place
 * until reload.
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

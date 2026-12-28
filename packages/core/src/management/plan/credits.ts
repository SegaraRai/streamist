interface PlannedCredit {
  artistId: string;
  role: string;
  roleLabel?: string | null | undefined;
  creditedAs?: string | null | undefined;
  leadingJoin?: string | null | undefined;
}

/**
 * Returns `credits` with each one that `replace` returns credits for replaced by them, in place.
 * A replacement for an artist who already has a credit in the same role joins that credit: the
 * earlier of the two stays, with the wording of the other if it has none.
 */
export function replaceCredits<T extends PlannedCredit>(
  credits: readonly T[],
  replace: (credit: T) => readonly T[] | null,
): T[] {
  const entries = credits.flatMap((credit) => {
    const replacements = replace(credit);
    return (replacements ?? [credit]).map((entry) => ({
      credit: entry,
      replaced: replacements !== null,
    }));
  });
  const roleKey = ({ artistId, role, roleLabel }: T) =>
    JSON.stringify([artistId, role, roleLabel ?? null]);

  for (const entry of entries.filter(({ replaced }) => replaced)) {
    const key = roleKey(entry.credit);
    const existing = entries.find((other) => !other.replaced && roleKey(other.credit) === key);
    if (!existing) {
      continue;
    }
    const [first, second] =
      entries.indexOf(entry) < entries.indexOf(existing) ? [entry, existing] : [existing, entry];
    first.credit = {
      ...first.credit,
      creditedAs: first.credit.creditedAs ?? second.credit.creditedAs,
    };
    first.replaced = false;
    entries.splice(entries.indexOf(second), 1);
  }

  const seen = new Set<string>();
  return entries
    .map(({ credit }) => credit)
    .filter((credit) => {
      const key = JSON.stringify([roleKey(credit), credit.creditedAs ?? null]);
      return !seen.has(key) && !!seen.add(key);
    });
}

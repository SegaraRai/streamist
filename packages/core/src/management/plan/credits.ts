/** Returns a filter that drops credits repeating an artist in the same role and wording. */
export function uniqueCredit() {
  const seen = new Set<string>();
  return (credit: {
    artistId: string;
    role: string;
    roleLabel?: string | null | undefined;
    creditedAs?: string | null | undefined;
  }): boolean => {
    const creditKey = JSON.stringify([
      credit.artistId,
      credit.role,
      credit.roleLabel,
      credit.creditedAs,
    ]);
    if (seen.has(creditKey)) {
      return false;
    }
    seen.add(creditKey);
    return true;
  };
}

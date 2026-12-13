export interface CreditDraft extends CreditPayload {
  key: string;
}

export interface CreditPayload {
  creditedAs?: string | undefined;
  joinPhrase?: string | undefined;
  artistId: string;
  role: string;
}

export function creditDrafts(credits: readonly CreditPayload[]): CreditDraft[] {
  return credits.map((credit, index) => ({
    key: `credit-${index}`,
    ...(credit.creditedAs && { creditedAs: credit.creditedAs }),
    ...(credit.joinPhrase !== undefined && { joinPhrase: credit.joinPhrase }),
    artistId: credit.artistId,
    role: credit.role,
  }));
}

export function creditPayload(drafts: readonly CreditDraft[]): CreditPayload[] {
  return drafts.map(({ artistId, role, creditedAs, joinPhrase }) => ({
    ...(creditedAs && { creditedAs }),
    ...(joinPhrase !== undefined && { joinPhrase }),
    artistId: artistId.trim(),
    role: role.trim(),
  }));
}

export function creditsAreValid(drafts: readonly CreditDraft[]): boolean {
  return drafts.every(({ artistId, role }) => Boolean(artistId.trim() && role.trim()));
}

export function displayCredits(
  credits: readonly (CreditPayload & { artistName: string })[],
  fallback: string,
) {
  const performers = credits.filter((c) => ["primary", "featured", "guest"].includes(c.role));
  if (!performers.length) {
    return fallback;
  }
  return performers
    .map(
      (credit, i) =>
        (credit.creditedAs ?? credit.artistName) +
        (i === performers.length - 1 ? "" : (credit.joinPhrase ?? ", ")),
    )
    .join("");
}
export function creditSearchText(
  credits?: readonly (CreditPayload & { artistName: string; aliases?: string[] | undefined })[],
) {
  return (
    credits?.flatMap((c) => [c.artistName, c.creditedAs, ...(c.aliases ?? [])]).join(" ") ?? ""
  );
}

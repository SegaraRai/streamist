import type { ArtistCreditView } from "@streamist/client";
import { artistNameKey, isArtistLineCredit } from "@streamist/core/library";

import type { LibraryLists } from "./library-query.ts";

/** An artist on the other side of a vocalist credit. */
export interface VocalPartner {
  id: string;
  name: string;
  /** Distinct wordings of the vocalist's role, such as "CV". */
  roleLabels: string[];
}

export interface VocalPartners {
  /** Who sings for this artist, such as a character's voice actors. */
  vocalists: VocalPartner[];
  /** Artists that this one sings for, such as an actor's characters. */
  singsFor: VocalPartner[];
}

export interface CreditWording {
  /** Null for credits by the artist's own name. */
  creditedAs: string | null;
  /** Number of albums and tracks using it. */
  count: number;
}

function creditLists(library: LibraryLists): (readonly ArtistCreditView[])[] {
  return [...library.collections.filter(({ kind }) => kind === "album"), ...library.tracks].flatMap(
    ({ credits }) => (credits?.length ? [credits] : []),
  );
}

/** Every wording the artist is credited by, most used first. */
export function creditWordings(library: LibraryLists, artistId: string): CreditWording[] {
  const counts = new Map<string | null, number>();
  for (const credits of creditLists(library)) {
    const used = new Set(
      credits
        .filter((credit) => credit.artistId === artistId)
        .map(({ creditedAs }) => creditedAs ?? null),
    );
    for (const creditedAs of used) {
      counts.set(creditedAs, (counts.get(creditedAs) ?? 0) + 1);
    }
  }
  return Array.from(counts, ([creditedAs, count]) => ({
    creditedAs,
    count,
  })).toSorted((left, right) => right.count - left.count);
}

/** Credited wordings that an import would not match to the artist by its name or aliases. */
export function wordingsWithoutAlias(
  wordings: readonly string[],
  name: string,
  aliases: readonly string[],
): string[] {
  const known = new Set([name, ...aliases].map(artistNameKey));
  return wordings.filter((wording) => {
    const key = artistNameKey(wording);
    return !known.has(key) && !!known.add(key);
  });
}

const nameKey = (name: string) => artistNameKey(name).replaceAll(" ", "");

function uniqueArtists(credits: readonly ArtistCreditView[]): ArtistCreditView[] {
  const seen = new Set<string>();
  return credits.filter(({ artistId }) => !seen.has(artistId) && !!seen.add(artistId));
}

/**
 * Pairs the vocalists of one album or track with the artists they sing for. Credits do not record
 * this, so it follows the text of the artist line, then the order when the numbers match. Vocalists
 * that neither settles are left out.
 */
export function vocalPairs(
  credits: readonly ArtistCreditView[],
): { vocalist: ArtistCreditView; artist: ArtistCreditView }[] {
  const vocalists = uniqueArtists(credits.filter(({ role }) => role === "vocalist"));
  const artists = uniqueArtists(credits.filter(isArtistLineCredit));
  const [only] = artists;
  if (only && artists.length === 1) {
    return vocalists.map((vocalist) => ({
      vocalist,
      artist: only,
    }));
  }

  const named = new Map(
    artists.map((artist) => {
      const text = nameKey(artist.creditedAs ?? "");
      return [
        artist,
        vocalists.filter(({ artistName, creditedAs }) =>
          [artistName, creditedAs ?? ""].some((name) => {
            const key = nameKey(name);
            return key !== "" && text.includes(key);
          }),
        ),
      ] as const;
    }),
  );
  // "A & B (X, Y)": the parentheses on B name the vocalists of A as well.
  const shared = [...named.values()].some(({ length }) => length === 0);
  const pairs = [...named].flatMap(([artist, singers]) =>
    shared && singers.length > 1
      ? []
      : singers.map((vocalist) => ({
          vocalist,
          artist,
        })),
  );

  const otherArtists = artists.filter((artist) => !pairs.some((pair) => pair.artist === artist));
  const otherVocalists = vocalists.filter(
    (vocalist) => !pairs.some((pair) => pair.vocalist === vocalist),
  );
  if (otherArtists.length === otherVocalists.length) {
    for (const [index, artist] of otherArtists.entries()) {
      const vocalist = otherVocalists[index];
      if (vocalist) {
        pairs.push({
          vocalist,
          artist,
        });
      }
    }
  }
  return pairs;
}

/** Finds who sings for the artist and whom the artist sings for, most shared works first. */
export function vocalPartners(library: LibraryLists, artistId: string): VocalPartners {
  const vocalists = new Map<string, VocalPartner & { count: number }>();
  const singsFor = new Map<string, VocalPartner & { count: number }>();
  const add = (
    partners: typeof vocalists,
    { artistId: id, artistName: name }: ArtistCreditView,
    roleLabel: string | null | undefined,
  ) => {
    const partner = partners.get(id) ?? {
      id,
      name,
      roleLabels: [],
      count: 0,
    };
    partner.count += 1;
    if (roleLabel && !partner.roleLabels.includes(roleLabel)) {
      partner.roleLabels.push(roleLabel);
    }
    partners.set(id, partner);
  };
  for (const credits of creditLists(library)) {
    if (!credits.some((credit) => credit.artistId === artistId)) {
      continue;
    }
    for (const { vocalist, artist } of vocalPairs(credits)) {
      if (vocalist.artistId === artist.artistId) {
        continue;
      }
      if (artist.artistId === artistId) {
        add(vocalists, vocalist, vocalist.roleLabel);
      } else if (vocalist.artistId === artistId) {
        add(singsFor, artist, vocalist.roleLabel);
      }
    }
  }
  const sorted = (partners: typeof vocalists) =>
    [...partners.values()]
      .toSorted((left, right) => right.count - left.count)
      .map(({ id, name, roleLabels }) => ({
        id,
        name,
        roleLabels,
      }));
  return {
    vocalists: sorted(vocalists),
    singsFor: sorted(singsFor),
  };
}

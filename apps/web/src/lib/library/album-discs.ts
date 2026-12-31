import type { Track } from "@streamist/client";
import type { AlbumDisc } from "@streamist/core/library";

import type { WholeContents } from "./library-contents.ts";

/** Album disc derived from track disc numbers, explicit disc metadata, or both. */
export interface ListedDisc extends AlbumDisc {
  readonly tracks: readonly Track[];
}

/** Lists an album's discs in ascending order from complete `contents`. */
export function listedDiscs(contents: WholeContents, albumId: string): ListedDisc[] {
  const known = new Map(
    contents.collections
      .find(({ id }) => id === albumId)
      ?.discs?.map((disc) => [disc.discNumber, disc]),
  );
  const tracks = Map.groupBy(
    contents.tracks.filter((track) => track.albumId === albumId),
    (track) => track.discNumber ?? 1,
  );
  return [...new Set([...known.keys(), ...tracks.keys()])]
    .toSorted((left, right) => left - right)
    .map((discNumber) => ({
      discNumber,
      title: known.get(discNumber)?.title ?? null,
      catalog: known.get(discNumber)?.catalog ?? null,
      tracks: tracks.get(discNumber) ?? [],
    }));
}

/** Editable disc title and catalog fields keyed by disc number. */
export type DiscDrafts = Readonly<
  Record<
    number,
    {
      readonly title: string;
      readonly catalog: string;
    }
  >
>;

export function discDrafts(discs: readonly AlbumDisc[]): DiscDrafts {
  return Object.fromEntries(
    discs.map(({ discNumber, title, catalog }) => [
      discNumber,
      {
        title: title ?? "",
        catalog: catalog ?? "",
      },
    ]),
  );
}

/** Converts form drafts to `AlbumDisc` entries, omitting discs with neither a title nor a catalog number. */
export function discPayload(drafts: DiscDrafts): AlbumDisc[] {
  return Object.entries(drafts)
    .map(([discNumber, { title, catalog }]) => ({
      discNumber: Number(discNumber),
      title: title.trim() || null,
      catalog: catalog.trim() || null,
    }))
    .filter(({ title, catalog }) => title !== null || catalog !== null)
    .toSorted((left, right) => left.discNumber - right.discNumber);
}

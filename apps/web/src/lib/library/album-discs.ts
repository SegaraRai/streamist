import type { Track } from "@streamist/client";
import { mergeDiscs, type AlbumDisc, type DiscNumberChange } from "@streamist/core/library";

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

/** Returns whether two discs sharing a disc number appear to be distinct discs. */
function differ(source: ListedDisc, target: ListedDisc): boolean {
  const taken = new Set(target.tracks.map(({ trackNumber }) => trackNumber));
  return (
    source.tracks.some(({ trackNumber }) => !!trackNumber && taken.has(trackNumber)) ||
    mergeDiscs([target], [source], []).lost.length > 0
  );
}

/**
 * Suggests target disc numbers when merging a source album into a target album. Keeps existing
 * numbers unless a disc conflicts with a different disc of the same number, in which case all
 * source discs are appended after the target's last disc. Non-overlapping halves of the same disc
 * remain on the same number.
 */
export function suggestedDiscNumbers(
  source: readonly ListedDisc[],
  target: readonly ListedDisc[],
): DiscNumberChange[] {
  const targetDiscs = new Map(target.map((disc) => [disc.discNumber, disc]));
  const clash = source.some((disc) => {
    const taken = targetDiscs.get(disc.discNumber);
    return taken && differ(disc, taken);
  });
  const last = Math.max(0, ...targetDiscs.keys());
  return source.map(({ discNumber }, index) => ({
    from: discNumber,
    to: clash ? last + index + 1 : discNumber,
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

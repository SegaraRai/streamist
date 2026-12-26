import {
  formatArtistCredits,
  formatReleaseDate,
  type ArtistCredit,
  type PublicLibraryEntity,
  type ReleaseDate,
} from "@streamist/core/library";
import type { AlbumMergePreview, TrackBatchPreview } from "@streamist/core/management";

/** The names of artists and tags by their IDs, which previews give. */
export type Names = ReadonlyMap<string, string>;

export function namesOf(entities: readonly PublicLibraryEntity[]): Names {
  return new Map(
    entities.flatMap((entity) =>
      entity.entityType === "artist" || entity.entityType === "tag"
        ? [[entity.id as string, entity.name] as const]
        : [],
    ),
  );
}

/** The artist line of an album or track, as the web app shows it. */
export function creditLine(credits: readonly ArtistCredit[], names: Names) {
  return formatArtistCredits(
    credits.map((credit) => ({
      ...credit,
      artistName: names.get(credit.artistId) ?? credit.artistId,
    })),
  );
}

const count = (number: number, one: string) => `${String(number)} ${one}${number === 1 ? "" : "s"}`;

const date = (value: ReleaseDate | null | undefined) => (value ? formatReleaseDate(value) : "none");

const tagList = (ids: readonly string[], names: Names) =>
  ids.map((id) => names.get(id) ?? id).join(", ") || "none";

/** What an edit changes in one track, in a few words. */
export function trackChange(
  { before, after }: Pick<TrackBatchPreview["tracks"][number], "before" | "after">,
  names: Names,
): string {
  const tags = (
    sign: string,
    ids: readonly string[] | undefined,
    others: readonly string[] | undefined,
  ) => (ids ?? []).filter((id) => !others?.includes(id)).map((id) => sign + (names.get(id) ?? id));
  const parts = [
    ...tags("+", after.tagIds, before.tagIds),
    ...tags("-", before.tagIds, after.tagIds),
  ];
  if (after.genre !== undefined) {
    parts.push(`genre ${before.genre ?? "none"} → ${after.genre ?? "none"}`);
  }
  if (after.releaseDate !== undefined) {
    parts.push(`released ${date(before.releaseDate)} → ${date(after.releaseDate)}`);
  }
  if (after.credits) {
    // Credits can differ in what the artist line leaves out, such as a composer.
    const [from, to] = [creditLine(before.credits ?? [], names), creditLine(after.credits, names)];
    parts.push(from === to ? "other credits" : `credits ${from || "none"} → ${to}`);
  }
  return parts.join(", ") || "no change";
}

/** What merging two albums does, a line for each thing worth looking over. */
export function albumMergeLines(preview: AlbumMergePreview, names: Names): string[] {
  const { removedAlbum, retainedAlbum, lostDiscs, tracks, images, deletedArtists } = preview;
  const { before, after } = retainedAlbum;
  const lines = [
    `Merge ${removedAlbum.title} into ${retainedAlbum.title}, ` +
      `with ${count(tracks.length, "track")} and ${count(images.length, "image")}.`,
  ];
  if (after.tagIds.length > before.tagIds.length) {
    const own = retainedAlbum.trackCount;
    lines.push(
      `Tags become ${tagList(after.tagIds, names)}` +
        (own > 0 ? `, also for the ${count(own, "track")} already there.` : "."),
    );
  }
  if (date(before.releaseDate) !== date(after.releaseDate)) {
    lines.push(`Release date becomes ${date(after.releaseDate)}.`);
  }
  const dated = tracks.filter(
    (track) => date(track.previousReleaseDate) !== date(track.releaseDate),
  );
  if (dated.length > 0) {
    lines.push(
      `Release date ${date(removedAlbum.releaseDate)} is kept on ${count(dated.length, "track")}.`,
    );
  }
  if (before.description !== after.description) {
    lines.push("The description is taken over.");
  } else if (removedAlbum.description && removedAlbum.description !== after.description) {
    lines.push(`The description of ${removedAlbum.title} is lost.`);
  }
  if (lostDiscs.length > 0) {
    lines.push(
      `Lost, as the disc numbers are taken: ${lostDiscs
        .map(({ discNumber, title, catalog }) =>
          [`disc ${String(discNumber)}`, title, catalog].filter(Boolean).join(" "),
        )
        .join(", ")}.`,
    );
  }
  const unset = images.filter(({ previousRole, role }) => previousRole !== role);
  if (unset.length > 0) {
    lines.push(
      `Images that lose their role: ${unset
        .map(({ name, previousRole }) => `${name} (${previousRole ?? ""})`)
        .join(", ")}.`,
    );
  }
  if (deletedArtists.length > 0) {
    lines.push(deletedArtistsLine(deletedArtists));
  }
  return lines;
}

export const deletedArtistsLine = (artists: readonly { name: string }[]) =>
  `Deleted, as nothing credits them any more: ${artists.map(({ name }) => name).join(", ")}.`;

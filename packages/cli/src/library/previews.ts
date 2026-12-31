import {
  formatArtistCredits,
  formatReleaseDate,
  type ArtistCredit,
  type PublicLibraryEntity,
  type ReleaseDate,
} from "@streamist/core/library";
import type {
  AlbumMergePreview,
  ArtistSplitPreview,
  TrackBatchPreview,
} from "@streamist/core/management";

/** Map of artist and tag IDs to display names, used to format previews. */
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

/** Formats the artist credit line for an album or track, matching the web app. */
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

/** Summarizes the field changes an edit makes to a single track. */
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
    // Credits may differ only in roles omitted from the artist line, such as composer.
    const [from, to] = [creditLine(before.credits ?? [], names), creditLine(after.credits, names)];
    parts.push(from === to ? "other credits" : `credits ${from || "none"} → ${to}`);
  }
  return parts.join(", ") || "no change";
}

/** Formats a line-by-line summary of the changes and losses from merging two albums. */
export function albumMergeLines(preview: AlbumMergePreview, names: Names): string[] {
  const { removedAlbum, retainedAlbum, lostDiscs, tracks, images, deletedArtists } = preview;
  const { before, after } = retainedAlbum;
  const lines = [
    `Merge ${removedAlbum.title} into ${retainedAlbum.title}, ` +
      `with ${count(tracks.length, "track")} and ${count(images.length, "image")}.`,
  ];
  const moved = Map.groupBy(
    tracks.filter(({ previousDiscNumber, discNumber }) => previousDiscNumber !== discNumber),
    ({ previousDiscNumber }) => previousDiscNumber,
  );
  for (const [from, onDisc] of [...moved].toSorted(([left], [right]) => left - right)) {
    lines.push(
      `Disc ${String(from)} becomes disc ${String(onDisc[0]!.discNumber)}, with ${count(onDisc.length, "track")}.`,
    );
  }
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
      `Dropped disc metadata (target already defines conflicting values): ${lostDiscs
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

/** Formats a line-by-line summary of an artist split, including every changed artist line. */
export function artistSplitLines(preview: ArtistSplitPreview): string[] {
  const { sourceArtist, artists, creditedAs, albums, tracks } = preview;
  const lines = [
    `Split ${sourceArtist.name} into ${artists
      .map(({ name, created }) => (created ? `${name} (new)` : name))
      .join(", ")}, on ${count(albums.length, "album")} and ${count(tracks.length, "track")}.`,
  ];
  for (const { name, addedAliases, conflicts, leftOutOf } of artists) {
    if (addedAliases.length > 0) {
      lines.push(`${name} gets the aliases ${addedAliases.join(", ")}.`);
    }
    if (conflicts.length > 0) {
      lines.push(
        `${name} shares a name or alias with ${conflicts
          .map((artist) => `${artist.name} (${artist.id})`)
          .join(", ")}.`,
      );
    }
    if (leftOutOf.length > 0) {
      lines.push(
        `${name} is not added to these credits: ${leftOutOf
          .map(
            (left) =>
              `${left.role} (${count(left.albums, "album")}, ${count(left.tracks, "track")})`,
          )
          .join(", ")}.`,
      );
    }
  }
  const changed = [...albums, ...tracks].filter(
    ({ before, after }) => before.artistLine !== after.artistLine,
  );
  for (const { title, before, after } of changed) {
    lines.push(`${title}: ${before.artistLine} → ${after.artistLine}`);
  }
  const left = creditedAs.filter(({ split }) => !split);
  if (left.length > 0) {
    lines.push(
      `Not split: ${left
        .map(
          (wording) =>
            `${wording.creditedAs === null ? "credits without creditedAs" : JSON.stringify(wording.creditedAs)} ` +
            `(${count(wording.albums, "album")}, ${count(wording.tracks, "track")})`,
        )
        .join(", ")}.`,
    );
  }
  lines.push(
    sourceArtist.deleted
      ? `${sourceArtist.name} will be deleted (no longer referenced).`
      : `${sourceArtist.name} will be kept (still referenced).`,
  );
  return lines;
}

export const deletedArtistsLine = (artists: readonly { name: string }[]) =>
  `Deleted, as nothing credits them any more: ${artists.map(({ name }) => name).join(", ")}.`;

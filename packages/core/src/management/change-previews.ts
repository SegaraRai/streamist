import { z } from "zod";

import { mergeDiscs } from "../library/album-discs.ts";
import { artistNameKey } from "../library/artist-name-key.ts";
import {
  ArtistCreditSchema,
  ArtistCreditsSchema,
  formatArtistCredits,
  type ArtistCredit,
  type CreditRole,
} from "../library/credits.ts";
import {
  AlbumSchema,
  ArtistSchema,
  ImageRoleSchema,
  ReleaseDateSchema,
  TagIdsSchema,
  TrackSchema,
  type Entity,
} from "../library/entities.ts";
import { entityKey } from "../library/entity-key.ts";
import { ImageIdSchema, NonEmptyTextSchema, RevisionSchema } from "../primitives.ts";
import type { AlbumMergeCommandSchema, ArtistSplitCommandSchema } from "./management.ts";
import { splitRole } from "./plan/artist-split.ts";
import { LibraryCommandPlanError, type PlannedEntityWrite } from "./plan/draft.ts";

/*
 * Dry-run preview schemas and builders for bulk mutations. Previews are derived directly from the
 * planned entity writes so they always match actual execution.
 */

const BATCH_FIELDS = ["tagIds", "genre", "releaseDate", "credits"] as const;

/** Unreferenced artists automatically deleted by the operation. */
const deletedArtists = z.array(
  ArtistSchema.pick({
    id: true,
    name: true,
  }),
);

/** Track fields editable by batch update; only modified fields are populated in previews. */
const TrackBatchFieldsSchema = z.object({
  tagIds: TagIdsSchema.optional(),
  genre: z.string().nullable().optional(),
  releaseDate: ReleaseDateSchema.nullable().optional(),
  credits: ArtistCreditsSchema.optional(),
});

export const TrackBatchPreviewSchema = z.object({
  revision: RevisionSchema,
  /** Targeted tracks in input order; unchanged tracks have empty `before` and `after` objects. */
  tracks: z.array(
    TrackSchema.pick({
      id: true,
      title: true,
    }).extend({
      before: TrackBatchFieldsSchema,
      after: TrackBatchFieldsSchema,
    }),
  ),
  deletedArtists,
});

export type TrackBatchPreview = z.infer<typeof TrackBatchPreviewSchema>;

const mergedAlbumFields = AlbumSchema.pick({
  tagIds: true,
  releaseDate: true,
  description: true,
  discs: true,
});

export const AlbumMergePreviewSchema = z.object({
  revision: RevisionSchema,
  /** Source album being removed, including fields not copied to the target (title, credits, etc.). */
  removedAlbum: mergedAlbumFields.extend(
    AlbumSchema.pick({
      id: true,
      title: true,
      sortTitle: true,
      titleLanguage: true,
      credits: true,
    }).shape,
  ),
  retainedAlbum: AlbumSchema.pick({ id: true, title: true }).extend({
    /** Existing tracks on the target album, which will inherit the merged album's tags. */
    trackCount: z.int().nonnegative(),
    before: mergedAlbumFields,
    after: mergedAlbumFields,
  }),
  /** Source disc titles and catalog numbers dropped due to conflicting values on the target disc. */
  lostDiscs: AlbumSchema.shape.discs.unwrap(),
  /** Tracks moved from source to target, showing release dates materialized onto tracks when the source album's date differed. */
  tracks: z.array(
    TrackSchema.pick({
      id: true,
      title: true,
      discNumber: true,
      trackNumber: true,
      releaseDate: true,
    }).extend({
      previousDiscNumber: TrackSchema.shape.discNumber.unwrap(),
      previousReleaseDate: ReleaseDateSchema.nullable(),
    }),
  ),
  /** Images moved from source to target, showing roles cleared when the target already had an image in that role. */
  images: z.array(
    z.object({
      id: ImageIdSchema,
      name: NonEmptyTextSchema,
      previousRole: ImageRoleSchema.nullable(),
      role: ImageRoleSchema.nullable(),
    }),
  ),
  deletedArtists,
});

export type AlbumMergePreview = z.infer<typeof AlbumMergePreviewSchema>;

const splitCredits = z.object({
  credits: ArtistCreditsSchema,
  /** The artist line as displayed; a split that divides the name correctly leaves it unchanged. */
  artistLine: z.string(),
});

const splitChange = z.object({
  title: NonEmptyTextSchema,
  before: splitCredits,
  after: splitCredits,
});

const namedArtist = ArtistSchema.pick({ id: true, name: true });

export const ArtistSplitPreviewSchema = z.object({
  revision: RevisionSchema,
  sourceArtist: namedArtist.extend({
    /** False when credits, aliases, images, a description or the trash still need the artist. */
    deleted: z.boolean(),
    /** Aliases that stay with the artist. */
    aliases: z.array(NonEmptyTextSchema),
  }),
  /** Every wording the source artist is credited by, and whether the split covers it. */
  creditedAs: z.array(
    z.object({
      creditedAs: NonEmptyTextSchema.nullable(),
      albums: z.int().nonnegative(),
      tracks: z.int().nonnegative(),
      split: z.boolean(),
    }),
  ),
  artists: z.array(
    namedArtist.extend({
      created: z.boolean(),
      addedAliases: z.array(NonEmptyTextSchema),
      /**
       * Other artists that already have the name of a created artist or one of `addedAliases`.
       * Use the existing artist instead of creating a duplicate; an alias two artists share is
       * ambiguous to imports.
       */
      conflicts: z.array(namedArtist),
      /**
       * Roles of split credits that this artist is left out of, with the number of works, such as
       * the composer credits of a voice actor.
       */
      leftOutOf: z.array(
        z.object({
          role: ArtistCreditSchema.shape.role.unwrap(),
          albums: z.int().nonnegative(),
          tracks: z.int().nonnegative(),
        }),
      ),
    }),
  ),
  albums: z.array(splitChange.extend({ id: AlbumSchema.shape.id })),
  tracks: z.array(splitChange.extend({ id: TrackSchema.shape.id })),
});

export type ArtistSplitPreview = z.infer<typeof ArtistSplitPreviewSchema>;

/** Pairs each updated entity write of `entityType` with its pre-change entity state. */
function changesOf<T extends Entity["entityType"]>(
  before: ReadonlyMap<string, Entity>,
  writes: readonly PlannedEntityWrite[],
  entityType: T,
) {
  type Typed = Extract<Entity, { entityType: T }>;
  return writes.flatMap((write) => {
    if (write.type !== "put" || write.entity.entityType !== entityType) {
      return [];
    }
    const old = before.get(entityKey(entityType, write.entity.id));
    if (!old) {
      return [];
    }
    return [
      {
        old: old as Typed,
        next: write.entity as Typed,
      },
    ];
  });
}

const byKey = (entities: readonly Entity[]) =>
  new Map(entities.map((entity) => [entityKey(entity.entityType, entity.id), entity]));

function artistsDeletedBy(
  before: ReadonlyMap<string, Entity>,
  writes: readonly PlannedEntityWrite[],
): z.infer<typeof deletedArtists> {
  return writes.flatMap((write) => {
    const artist =
      write.type === "delete" && write.entityType === "artist"
        ? before.get(entityKey("artist", write.entityId))
        : undefined;
    if (artist?.entityType !== "artist") {
      return [];
    }
    return [
      {
        id: artist.id,
        name: artist.name,
      },
    ];
  });
}

/** Builds a `TrackBatchPreview` by diffing `track.batchUpdate` planned writes against `entities`. */
export function previewTrackBatch(
  entities: readonly Entity[],
  writes: readonly PlannedEntityWrite[],
): Omit<TrackBatchPreview, "revision"> {
  const before = byKey(entities);
  return {
    tracks: changesOf(before, writes, "track").map(({ old, next }) => {
      const changed = BATCH_FIELDS.filter(
        (field) => JSON.stringify(old[field]) !== JSON.stringify(next[field]),
      );
      const fieldsOf = (track: typeof old) =>
        Object.fromEntries(changed.map((field) => [field, track[field]]));
      return {
        id: old.id,
        title: old.title,
        before: fieldsOf(old),
        after: fieldsOf(next),
      };
    }),
    deletedArtists: artistsDeletedBy(before, writes),
  };
}

/** Builds an `AlbumMergePreview` by diffing `album.merge` planned writes against `entities`. */
export function previewAlbumMerge(
  entities: readonly Entity[],
  merge: z.infer<typeof AlbumMergeCommandSchema>,
  writes: readonly PlannedEntityWrite[],
): Omit<AlbumMergePreview, "revision"> {
  const before = byKey(entities);
  const source = before.get(entityKey("album", merge.sourceAlbumId));
  const [target] = changesOf(before, writes, "album");
  if (source?.entityType !== "album" || !target) {
    throw new LibraryCommandPlanError("album_not_found");
  }
  const fieldsOf = ({ tagIds, releaseDate, description, discs }: typeof source) => ({
    tagIds,
    releaseDate,
    description,
    discs,
  });
  return {
    removedAlbum: {
      id: source.id,
      title: source.title,
      sortTitle: source.sortTitle,
      titleLanguage: source.titleLanguage,
      credits: source.credits,
      ...fieldsOf(source),
    },
    retainedAlbum: {
      id: target.old.id,
      title: target.old.title,
      trackCount: entities.filter(
        (entity) => entity.entityType === "track" && entity.albumId === target.old.id,
      ).length,
      before: fieldsOf(target.old),
      after: fieldsOf(target.next),
    },
    lostDiscs: mergeDiscs(target.old.discs, source.discs, merge.discNumbers).lost,
    tracks: changesOf(before, writes, "track")
      .map(({ old, next }) => ({
        id: next.id,
        title: next.title,
        previousDiscNumber: old.discNumber,
        discNumber: next.discNumber,
        trackNumber: next.trackNumber,
        previousReleaseDate: old.releaseDate,
        releaseDate: next.releaseDate,
      }))
      .toSorted(
        (left, right) => left.discNumber - right.discNumber || left.trackNumber - right.trackNumber,
      ),
    images: changesOf(before, writes, "image").map(({ old, next }) => ({
      id: next.id,
      name: next.name,
      previousRole: old.role,
      role: next.role,
    })),
    deletedArtists: artistsDeletedBy(before, writes),
  };
}

/**
 * Builds an `ArtistSplitPreview` by diffing `artist.split` planned writes against `entities`,
 * which must include every artist of the library.
 */
export function previewArtistSplit(
  entities: readonly Entity[],
  split: z.infer<typeof ArtistSplitCommandSchema>,
  writes: readonly PlannedEntityWrite[],
): Omit<ArtistSplitPreview, "revision"> {
  const before = byKey(entities);
  const artists = new Map(
    entities.flatMap((entity) => (entity.entityType === "artist" ? [[entity.id, entity]] : [])),
  );
  const source = artists.get(split.sourceArtistId);
  if (!source) {
    throw new LibraryCommandPlanError("artist_not_found");
  }
  const others = [...artists.values()].filter(({ id }) => id !== source.id);
  const next = new Map(artists);
  for (const write of writes) {
    if (write.type === "put" && write.entity.entityType === "artist") {
      next.set(write.entity.id, write.entity);
    }
  }
  const described = (credits: readonly ArtistCredit[]) => ({
    credits: [...credits],
    artistLine: formatArtistCredits(
      credits.map((credit) => ({
        ...credit,
        artistName: next.get(credit.artistId)?.name ?? credit.artistId,
      })),
    ),
  });
  const changes = <Id extends string>(
    changed: readonly Record<
      "old" | "next",
      { id: Id; title: string; credits: readonly ArtistCredit[] }
    >[],
  ) =>
    changed.map(({ old, next: after }) => ({
      id: old.id,
      title: old.title,
      before: described(old.credits),
      after: described(after.credits),
    }));

  const wordings = new Map<string | null, { albums: number; tracks: number }>();
  /** Number of works by the role of the credits to split. */
  const splitRoles = new Map<CreditRole, { albums: number; tracks: number }>();
  const add = <Key>(
    counts: Map<
      Key,
      {
        albums: number;
        tracks: number;
      }
    >,
    keys: ReadonlySet<Key>,
    { entityType }: Entity,
  ) => {
    for (const key of keys) {
      const count = counts.get(key) ?? {
        albums: 0,
        tracks: 0,
      };
      count[entityType === "album" ? "albums" : "tracks"] += 1;
      counts.set(key, count);
    }
  };
  for (const entity of entities) {
    if (entity.entityType !== "album" && entity.entityType !== "track") {
      continue;
    }
    const credits = entity.credits.filter(({ artistId }) => artistId === source.id);
    add(wordings, new Set(credits.map(({ creditedAs }) => creditedAs)), entity);
    const covered = credits.filter(({ creditedAs }) => split.creditedAs.includes(creditedAs));
    add(splitRoles, new Set(covered.map(({ role }) => role)), entity);
  }

  const deleted = writes.some((write) => write.type === "delete" && write.entityId === source.id);
  return {
    sourceArtist: {
      id: source.id,
      name: source.name,
      deleted,
      // An artist is only deleted once it has no aliases left.
      aliases: deleted ? [] : next.get(source.id)!.aliases,
    },
    creditedAs: [...wordings].map(([creditedAs, count]) => ({
      creditedAs,
      ...count,
      split: split.creditedAs.includes(creditedAs),
    })),
    artists: split.parts.map((part) => {
      const { artistId } = part;
      const artist = next.get(artistId)!;
      const old = artists.get(artistId);
      const addedAliases = artist.aliases.filter((alias) => !old?.aliases.includes(alias));
      const added = new Set([...(old ? [] : [artist.name]), ...addedAliases].map(artistNameKey));
      return {
        id: artist.id,
        name: artist.name,
        created: !old,
        addedAliases,
        conflicts: others
          .filter(
            ({ id, name, aliases }) =>
              id !== artistId && [name, ...aliases].some((held) => added.has(artistNameKey(held))),
          )
          .map(({ id, name }) => ({ id, name })),
        leftOutOf: [...splitRoles].flatMap(([role, count]) =>
          splitRole({ role }, part) === null ? [{ role, ...count }] : [],
        ),
      };
    }),
    albums: changes(changesOf(before, writes, "album")),
    tracks: changes(changesOf(before, writes, "track")),
  };
}

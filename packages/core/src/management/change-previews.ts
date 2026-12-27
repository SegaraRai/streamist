import { z } from "zod";

import { ArtistCreditsSchema } from "../library/credits.ts";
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
import type { AlbumMergeCommandSchema } from "./management.ts";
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
      language: true,
      credits: true,
    }).shape,
  ),
  retainedAlbum: AlbumSchema.pick({ id: true, title: true }).extend({
    /** Existing tracks on the target album, which will inherit the merged album's tags. */
    trackCount: z.int().nonnegative(),
    before: mergedAlbumFields,
    after: mergedAlbumFields,
  }),
  /** Source album disc metadata dropped because the target already defines the same disc numbers. */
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
  const takenDiscs = new Set(target.old.discs.map(({ discNumber }) => discNumber));
  return {
    removedAlbum: {
      id: source.id,
      title: source.title,
      sortTitle: source.sortTitle,
      language: source.language,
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
    lostDiscs: source.discs.filter(({ discNumber }) => takenDiscs.has(discNumber)),
    tracks: changesOf(before, writes, "track")
      .map(({ old, next }) => ({
        id: next.id,
        title: next.title,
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

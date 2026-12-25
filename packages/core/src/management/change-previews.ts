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
import { LibraryCommandPlanError, type PlannedEntityWrite } from "./management-plan.ts";
import type { AlbumMergeCommandSchema } from "./management.ts";

/*
 * What a change of many things would do, for someone to look over first. A preview is read off the
 * writes that the change itself would make, so that the two cannot differ.
 */

/** Artists that the change leaves without a credit, and that go with it. */
const deletedArtists = z.array(
  ArtistSchema.pick({
    id: true,
    name: true,
  }),
);

/** The fields of a track that an edit of many can change; only those that do change are there. */
const TrackBatchFieldsSchema = z.object({
  tagIds: TagIdsSchema.optional(),
  genre: z.string().nullable().optional(),
  releaseDate: ReleaseDateSchema.nullable().optional(),
  credits: ArtistCreditsSchema.optional(),
});

export const TrackBatchPreviewSchema = z.object({
  revision: RevisionSchema,
  /** Every track chosen, in the order they were given; one that stays as it is has no fields. */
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
  /** The source, with what the target does not take from it, such as its title and credits. */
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
    /** The tracks it has already, which get the tags of the source too. */
    trackCount: z.int().nonnegative(),
    before: mergedAlbumFields,
    after: mergedAlbumFields,
  }),
  /** Discs of the source that are lost, as the target has one with the same number. */
  lostDiscs: AlbumSchema.shape.discs.unwrap(),
  /** The tracks that move. One that went by the source's release date may have to hold it itself. */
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
  /** The images that move. One whose role the target has filled loses it. */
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

/** Pairs what is written with what there was, for the entities of one type. */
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

const BATCH_FIELDS = ["tagIds", "genre", "releaseDate", "credits"] as const;

/** What `writes`, those of a `track.batchUpdate`, change in `entities`. */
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

/** What `writes`, those of `merge`, change in `entities`. */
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

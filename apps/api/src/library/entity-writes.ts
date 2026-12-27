import {
  EntitySchema,
  type ArtistCredit,
  type Entity,
  type OfflineMutationEnvelope,
} from "@streamist/core/library";
import type { PlannedEntityWrite } from "@streamist/core/management";

import type { LibraryDurableObject } from "./durable-object.ts";
import { applyReorder, replaceEntries } from "./ordering.ts";
import deleteAlbumCredits from "./queries/entity-writes/delete-album-credits.sql";
import deleteAlbumDiscs from "./queries/entity-writes/delete-album-discs.sql";
import deleteAlbumTags from "./queries/entity-writes/delete-album-tags.sql";
import deleteArtistAliases from "./queries/entity-writes/delete-artist-aliases.sql";
import deleteTrackCredits from "./queries/entity-writes/delete-track-credits.sql";
import deleteTrackTags from "./queries/entity-writes/delete-track-tags.sql";
import deleteVisibilityRules from "./queries/entity-writes/delete-visibility-rules.sql";
import enqueueDeletion from "./queries/entity-writes/enqueue-object-deletion.sql";
import hasTrackAnalysis from "./queries/entity-writes/has-track-analysis.sql";
import insertAlbumCredits from "./queries/entity-writes/insert-album-credits.sql";
import insertAlbumDiscs from "./queries/entity-writes/insert-album-discs.sql";
import insertAlbumTags from "./queries/entity-writes/insert-album-tags.sql";
import insertArtistAliases from "./queries/entity-writes/insert-artist-aliases.sql";
import insertSyncEvent from "./queries/entity-writes/insert-sync-event.sql";
import insertTrackCredits from "./queries/entity-writes/insert-track-credits.sql";
import insertTrackTags from "./queries/entity-writes/insert-track-tags.sql";
import markEntityDeleted from "./queries/entity-writes/mark-entity-deleted.sql";
import upsertAlbum from "./queries/entity-writes/upsert-album.sql";
import upsertArtist from "./queries/entity-writes/upsert-artist.sql";
import upsertAttachment from "./queries/entity-writes/upsert-attachment.sql";
import upsertAudioVariant from "./queries/entity-writes/upsert-audio-variant.sql";
import upsertImageVariant from "./queries/entity-writes/upsert-image-variant.sql";
import upsertImage from "./queries/entity-writes/upsert-image.sql";
import upsertPlaylist from "./queries/entity-writes/upsert-playlist.sql";
import upsertRecord from "./queries/entity-writes/upsert-record.sql";
import upsertSourceFile from "./queries/entity-writes/upsert-source-file.sql";
import upsertSource from "./queries/entity-writes/upsert-source.sql";
import upsertTag from "./queries/entity-writes/upsert-tag.sql";
import upsertTrackTexts from "./queries/entity-writes/upsert-track-texts.sql";
import upsertTrack from "./queries/entity-writes/upsert-track.sql";
import getVariantImage from "./queries/media/get-variant-image.sql";
import getVariantTrack from "./queries/media/get-variant-track.sql";
import { ENTITY_TABLES } from "./relational-schema.ts";
import { assertLibraryOwner, currentRevision, setLibraryRevision } from "./store.ts";

type Operation = OfflineMutationEnvelope["operation"];

/**
 * A change as the sync history keeps it. A deleted variant leaves nothing to tell what it was a
 * variant of, so its event does: `variantOf` is null when that is gone too.
 */
export type RecordedOperation = Operation & { variantOf?: string | null };

export type EntityWrite =
  | Extract<PlannedEntityWrite, { type: "put" | "delete" }>
  | Extract<Operation, { type: "reorder" }>;

/** Writes entities as synced changes, one revision each. */
export interface EntityWriter {
  /**
   * Stores one change with its sync event, and returns the event's ID. The object of a deleted
   * entity is queued for deletion for `objectReason`; without one it stays.
   */
  write(change: EntityWrite, objectReason?: string): string;
  /** Makes the last change's revision the library's, once every change is written. */
  finish(): number;
}

/**
 * Starts a set of changes that follow the library's current revision. Every synced change to
 * entities goes through here. Use it within one transaction, up to `finish`.
 */
export function entityWriter(
  lib: LibraryDurableObject,
  /** The command or mutation that asked for the changes; null for the library's own upkeep. */
  mutationId: string | null = null,
): EntityWriter {
  let revision = currentRevision(lib);
  const occurredAt = new Date().toISOString();
  return {
    write(change, objectReason) {
      revision += 1;
      const eventId = crypto.randomUUID();
      insertSyncEvent.runSync(lib.sql, {
        revision,
        eventId,
        mutationId,
        operation: JSON.stringify(applyWrite(lib, change, revision, occurredAt, objectReason)),
        occurredAt,
      });
      return eventId;
    },
    finish() {
      setLibraryRevision(lib, revision, Date.now());
      return revision;
    },
  };
}

function applyWrite(
  lib: LibraryDurableObject,
  change: EntityWrite,
  revision: number,
  occurredAt: string,
  objectReason: string | undefined,
): RecordedOperation {
  if (change.type === "reorder") {
    return applyReorder(lib, change, revision);
  }
  if (change.type === "put") {
    const value = EntitySchema.parse({
      ...change.entity,
      revision,
      updatedAt: occurredAt,
    });
    persistEntity(lib, value, revision, Date.now());
    return {
      type: "put",
      entityType: value.entityType,
      entityId: value.id,
      value,
    };
  }
  const { entityType, entityId, objectKey } = change;
  const variantOf =
    entityType === "audioVariant"
      ? (getVariantTrack.runSync(lib.sql, { id: entityId })?.track_id ?? null)
      : entityType === "imageVariant"
        ? (getVariantImage.runSync(lib.sql, { id: entityId })?.image_id ?? null)
        : undefined;
  deleteEntity(lib, entityType, entityId, revision);
  if (objectKey && objectReason) {
    enqueueObjectDeletion(lib, objectKey, objectReason);
  }
  return {
    type: "delete",
    entityType,
    entityId,
    ...(variantOf === undefined ? {} : { variantOf }),
  };
}

/** Queues a stored object for deletion; wake the deletion consumer once it is committed. */
export function enqueueObjectDeletion(
  lib: LibraryDurableObject,
  objectKey: string,
  reason: string,
  nextAttemptAt = Date.now(),
): void {
  enqueueDeletion.runSync(lib.sql, {
    objectKey,
    reason,
    nextAttemptAt,
  });
}

/**
 * Stores an entity without a sync event. Only an import of a whole library calls it directly, as
 * clients then load the library afresh; everything else uses `entityWriter`.
 */
export function persistEntity(
  lib: LibraryDurableObject,
  entity: Entity,
  revision: number,
  updatedAt: number,
): void {
  if (entity.entityType === "user") {
    throw new Error("Accounts are not kept in a library");
  }
  if (
    entity.entityType === "track" &&
    !hasTrackAnalysis.runSync(lib.sql, {
      trackId: entity.id,
    })
  ) {
    // Tracks come only from transcoded sources, and the transcoder analyses every range.
    throw new Error(`Track ${entity.id} has no audio analysis`);
  }
  assertLibraryOwner(lib, entity.userId);
  upsertRecord.runSync(lib.sql, {
    id: entity.id,
    type: entity.entityType,
    revision,
    updatedAt,
  });
  storeRow(lib, entity);
}

const jsonOrNull = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(value);

/** Writes an entity to the table of its type, and the lists it holds to theirs. */
function storeRow(
  lib: LibraryDurableObject,
  entity: Exclude<Entity, { entityType: "user" }>,
): void {
  const { sql } = lib;
  switch (entity.entityType) {
    case "artist":
      upsertArtist.runSync(sql, {
        id: entity.id,
        name: entity.name,
        sortName: entity.sortName,
        language: entity.language,
        description: entity.description,
        createdAt: entity.createdAt,
      });
      deleteArtistAliases.runSync(sql, { ownerId: entity.id });
      insertArtistAliases.runSync(sql, {
        ownerId: entity.id,
        aliasesJson: JSON.stringify(entity.aliases),
      });
      return;
    case "tag":
      upsertTag.runSync(sql, {
        id: entity.id,
        name: entity.name,
        createdAt: entity.createdAt,
      });
      return;
    case "source":
      upsertSource.runSync(sql, {
        id: entity.id,
        kind: entity.kind,
        filename: entity.filename,
        createdAt: entity.createdAt,
      });
      return;
    case "album":
      upsertAlbum.runSync(sql, {
        id: entity.id,
        title: entity.title,
        sortTitle: entity.sortTitle,
        language: entity.language,
        description: entity.description,
        releaseDate: entity.releaseDate?.value ?? null,
        releasePrecision: entity.releaseDate?.precision ?? null,
        createdAt: entity.createdAt,
      });
      deleteAlbumDiscs.runSync(sql, { ownerId: entity.id });
      insertAlbumDiscs.runSync(sql, {
        ownerId: entity.id,
        discsJson: JSON.stringify(entity.discs),
      });
      deleteAlbumCredits.runSync(sql, { ownerId: entity.id });
      insertAlbumCredits.runSync(sql, listsOf(entity).credits);
      deleteAlbumTags.runSync(sql, { ownerId: entity.id });
      insertAlbumTags.runSync(sql, listsOf(entity).tags);
      return;
    case "track":
      upsertTrack.runSync(sql, {
        id: entity.id,
        albumId: entity.albumId,
        sourceFileId: entity.sourceFileId,
        title: entity.title,
        sortTitle: entity.sortTitle,
        language: entity.language,
        discNumber: entity.discNumber,
        trackNumber: entity.trackNumber,
        durationMs: entity.durationMs,
        releaseDate: entity.releaseDate?.value ?? null,
        releasePrecision: entity.releaseDate?.precision ?? null,
        genre: entity.genre,
        bpm: entity.bpm,
        isrc: entity.isrc,
        cueRangeJson: jsonOrNull(entity.cueRange),
        cueFlagsJson: JSON.stringify(entity.cueFlags),
        pregapFrames: entity.pregapFrames,
        postgapFrames: entity.postgapFrames,
        createdAt: entity.createdAt,
      });
      upsertTrackTexts.runSync(sql, {
        trackId: entity.id,
        comment: entity.comment,
        lyrics: entity.lyrics,
        sourceTagsJson: jsonOrNull(entity.sourceTags),
      });
      deleteTrackCredits.runSync(sql, { ownerId: entity.id });
      insertTrackCredits.runSync(sql, listsOf(entity).credits);
      deleteTrackTags.runSync(sql, { ownerId: entity.id });
      insertTrackTags.runSync(sql, listsOf(entity).tags);
      return;
    case "playlist":
      upsertPlaylist.runSync(sql, {
        id: entity.id,
        title: entity.title,
        description: entity.description,
        createdAt: entity.createdAt,
      });
      replaceEntries(lib, entity.id, entity.entries);
      return;
    case "image":
      upsertImage.runSync(sql, {
        id: entity.id,
        albumId: entity.owner.type === "album" ? entity.owner.id : null,
        artistId: entity.owner.type === "artist" ? entity.owner.id : null,
        playlistId: entity.owner.type === "playlist" ? entity.owner.id : null,
        sourceFileId: entity.sourceFileId,
        name: entity.name,
        role: entity.role,
        width: entity.width,
        height: entity.height,
        paletteJson: JSON.stringify(entity.palette),
        placeholder: entity.placeholder ?? null,
        createdAt: entity.createdAt,
      });
      return;
    case "attachment":
      upsertAttachment.runSync(sql, {
        id: entity.id,
        albumId: entity.albumId,
        sourceFileId: entity.sourceFileId,
        name: entity.name,
        createdAt: entity.createdAt,
      });
      return;
    case "sourceFile":
      upsertSourceFile.runSync(sql, {
        id: entity.id,
        sourceId: entity.sourceId,
        kind: entity.kind,
        filename: entity.filename,
        objectKey: entity.objectKey,
        mediaType: entity.mediaType,
        byteSize: entity.byteSize,
        sha256: entity.sha256,
        crc32: entity.crc32,
        parentSourceFileId: entity.parentSourceFileId,
        cueSheetFileId: entity.cueSheetFileId,
        cueFileIndex: entity.cueFileIndex,
        cueFileName: entity.cueFileName,
        mediaInfoJson:
          entity.audio || entity.image
            ? JSON.stringify({
                ...(entity.audio ? { audio: entity.audio } : {}),
                ...(entity.image ? { image: entity.image } : {}),
              })
            : null,
        createdAt: entity.createdAt,
      });
      return;
    case "audioVariant":
      upsertAudioVariant.runSync(sql, {
        id: entity.id,
        trackId: entity.trackId,
        purpose: entity.purpose,
        format: entity.format,
        objectKey: entity.objectKey,
        mediaType: entity.mediaType,
        byteSize: entity.byteSize,
        sha256: entity.sha256,
        crc32: entity.crc32,
        durationMs: entity.durationMs,
        createdAt: entity.createdAt,
      });
      return;
    case "imageVariant":
      upsertImageVariant.runSync(sql, {
        id: entity.id,
        imageId: entity.imageId,
        purpose: entity.purpose,
        format: entity.format,
        objectKey: entity.objectKey,
        mediaType: entity.mediaType,
        byteSize: entity.byteSize,
        sha256: entity.sha256,
        crc32: entity.crc32,
        width: entity.width,
        height: entity.height,
        createdAt: entity.createdAt,
      });
  }
}

/** The lists that albums and tracks share, as the queries that insert them take them. */
const listsOf = (owner: {
  id: string;
  credits: readonly ArtistCredit[];
  tagIds: readonly string[];
}) => ({
  credits: { ownerId: owner.id, creditsJson: JSON.stringify(owner.credits) },
  tags: { ownerId: owner.id, tagIdsJson: JSON.stringify(owner.tagIds) },
});

/**
 * Deletes an entity with the rows that belong to it alone, and leaves its record to tell that there
 * was one. It fails while another entity still names it.
 */
function deleteEntity(
  lib: LibraryDurableObject,
  entityType: Entity["entityType"],
  entityId: string,
  revision: number,
): void {
  if (entityType !== "user") {
    lib.sql.exec(`DELETE FROM ${ENTITY_TABLES[entityType]} WHERE id = ?`, entityId);
  }
  deleteVisibilityRules.runSync(lib.sql, {
    subjectType: entityType,
    subjectId: entityId,
  });
  markEntityDeleted.runSync(lib.sql, {
    revision,
    updatedAt: Date.now(),
    id: entityId,
  });
}

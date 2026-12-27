import { EntitySchema, type Entity, type OfflineMutationEnvelope } from "@streamist/core/library";
import type { PlannedEntityWrite } from "@streamist/core/management";

import type { LibraryDurableObject } from "./durable-object.ts";
import { applyReorder, replaceOrderRows } from "./ordering.ts";
import deleteImage from "./queries/entity-writes/delete-image.sql";
import deleteOrderedRelationGroupsForOwner from "./queries/entity-writes/delete-ordered-relation-groups-for-owner.sql";
import deleteOrderedRelationsForOwner from "./queries/entity-writes/delete-ordered-relations-for-owner.sql";
import deleteSourceFileTags from "./queries/entity-writes/delete-source-file-tags.sql";
import deleteVisibilityRules from "./queries/entity-writes/delete-visibility-rules.sql";
import enqueueDeletion from "./queries/entity-writes/enqueue-object-deletion.sql";
import hasTrackAnalysis from "./queries/entity-writes/has-track-analysis.sql";
import insertSyncEvent from "./queries/entity-writes/insert-sync-event.sql";
import markEntityDeleted from "./queries/entity-writes/mark-entity-deleted.sql";
import upsertAudioVariant from "./queries/entity-writes/upsert-audio-variant.sql";
import upsertEntity from "./queries/entity-writes/upsert-entity.sql";
import upsertImageVariant from "./queries/entity-writes/upsert-image-variant.sql";
import upsertImage from "./queries/entity-writes/upsert-image.sql";
import upsertMediaBlob from "./queries/entity-writes/upsert-media-blob.sql";
import upsertSourceFile from "./queries/entity-writes/upsert-source-file.sql";
import { currentRevision, setLibraryRevision } from "./store.ts";

type Operation = OfflineMutationEnvelope["operation"];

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
): Operation {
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
  deleteEntity(lib, entityType, entityId, revision);
  if (objectKey && objectReason) {
    enqueueObjectDeletion(lib, objectKey, objectReason);
  }
  return {
    type: "delete",
    entityType,
    entityId,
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
  if (
    entity.entityType === "track" &&
    !hasTrackAnalysis.runSync(lib.sql, {
      trackId: entity.id,
    })
  ) {
    // Tracks come only from transcoded sources, and the transcoder analyses every range.
    throw new Error(`Track ${entity.id} has no audio analysis`);
  }
  const typedMedia =
    entity.entityType === "image" ||
    entity.entityType === "sourceFile" ||
    entity.entityType === "audioVariant" ||
    entity.entityType === "imageVariant";
  upsertEntity.runSync(lib.sql, {
    entityType: entity.entityType,
    entityId: entity.id,
    payload: typedMedia ? null : JSON.stringify(entity),
    revision,
    updatedAt,
  });
  if (
    entity.entityType === "sourceFile" ||
    entity.entityType === "audioVariant" ||
    entity.entityType === "imageVariant"
  ) {
    if (entity.objectKey) {
      upsertMediaBlob.runSync(lib.sql, {
        objectKey: entity.objectKey,
        mediaType: entity.mediaType,
        byteSize: entity.byteSize,
        sha256: entity.sha256,
        crc32: entity.crc32,
        createdAt: entity.createdAt,
        updatedAt,
      });
    }
  }
  if (entity.entityType === "sourceFile") {
    upsertSourceFile.runSync(lib.sql, {
      sourceFileId: entity.id,
      sourceId: entity.sourceId,
      userId: entity.userId,
      kind: entity.kind,
      filename: entity.filename,
      blobObjectKey: entity.objectKey,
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
  } else if (entity.entityType === "audioVariant") {
    upsertAudioVariant.runSync(lib.sql, {
      variantId: entity.id,
      userId: entity.userId,
      trackId: entity.trackId,
      purpose: entity.purpose,
      format: entity.format,
      blobObjectKey: entity.objectKey,
      durationMs: entity.durationMs,
      createdAt: entity.createdAt,
    });
  } else if (entity.entityType === "imageVariant") {
    upsertImageVariant.runSync(lib.sql, {
      variantId: entity.id,
      userId: entity.userId,
      imageId: entity.imageId,
      purpose: entity.purpose,
      format: entity.format,
      blobObjectKey: entity.objectKey,
      width: entity.width,
      height: entity.height,
      createdAt: entity.createdAt,
    });
  }
  if (entity.entityType === "image") {
    upsertImage.runSync(lib.sql, {
      imageId: entity.id,
      ownerType: entity.owner.type,
      ownerId: entity.owner.id,
      name: entity.name,
      role: entity.role,
      sourceFileId: entity.sourceFileId,
      width: entity.width,
      height: entity.height,
      paletteAlgorithm: entity.palette.algorithm,
      dominantColor: entity.palette.dominant,
      accentColor: entity.palette.accent,
      paletteSwatchesJson: JSON.stringify(entity.palette.swatches),
      placeholder: entity.placeholder ?? null,
      createdAt: entity.createdAt,
    });
  }
  replaceOrderRows(lib, entity);
}

/** Marks an entity deleted, and deletes the rows that belong to it alone. */
function deleteEntity(
  lib: LibraryDurableObject,
  entityType: Entity["entityType"],
  entityId: string,
  revision: number,
): void {
  if (entityType === "image") {
    deleteImage.runSync(lib.sql, {
      imageId: entityId,
    });
  }
  if (entityType === "sourceFile") {
    deleteSourceFileTags.runSync(lib.sql, {
      sourceFileId: entityId,
    });
  }
  deleteVisibilityRules.runSync(lib.sql, {
    subjectType: entityType,
    subjectId: entityId,
  });
  deleteOrderedRelationsForOwner.runSync(lib.sql, {
    ownerType: entityType,
    ownerId: entityId,
  });
  deleteOrderedRelationGroupsForOwner.runSync(lib.sql, {
    ownerType: entityType,
    ownerId: entityId,
  });
  markEntityDeleted.runSync(lib.sql, {
    revision,
    updatedAt: Date.now(),
    entityType,
    entityId,
  });
}

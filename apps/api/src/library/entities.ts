import {
  EntitySchema,
  OfflineMutationEnvelopeSchema,
  mediaTypeForAudioVariant,
  type Entity,
  type TransformCommand,
} from "@streamist/core";

import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { ensureOrderRows, orderedIds, replaceOrderRows, sortByOrder } from "./ordering.ts";
import deleteImage from "./queries/entities/delete-image.sql";
import deleteSourceFileTags from "./queries/entities/delete-source-file-tags.sql";
import deleteVisibilityRules from "./queries/entities/delete-visibility-rules.sql";
import getAudioVariant from "./queries/entities/get-audio-variant.sql";
import getImageVariant from "./queries/entities/get-image-variant.sql";
import getImage from "./queries/entities/get-image.sql";
import getSourceFile from "./queries/entities/get-source-file.sql";
import hasTrackAnalysis from "./queries/entities/has-track-analysis.sql";
import listActive from "./queries/entities/list-active.sql";
import listByKeys from "./queries/entities/list-by-keys.sql";
import listImagesByOwners from "./queries/entities/list-images-by-owners.sql";
import listImages from "./queries/entities/list-images.sql";
import upsertAudioVariant from "./queries/entities/upsert-audio-variant.sql";
import upsertEntity from "./queries/entities/upsert-entity.sql";
import upsertImageVariant from "./queries/entities/upsert-image-variant.sql";
import upsertImage from "./queries/entities/upsert-image.sql";
import upsertMediaBlob from "./queries/entities/upsert-media-blob.sql";
import upsertSourceFile from "./queries/entities/upsert-source-file.sql";
import { currentRevision } from "./store.ts";
import { applyMutationInTransaction } from "./sync.ts";
import type { AudioVariantRow, EntityRow, ImageVariantRow, SourceFileRow } from "./types.ts";

export function activeEntities(lib: LibraryDurableObject): Entity[] {
  return listActive.runSync(lib.sql).map((row) => projectEntity(lib, row));
}

export function entitiesByKeys(
  lib: LibraryDurableObject,
  keys: readonly {
    entityType: Entity["entityType"];
    entityId: string;
  }[],
): Entity[] {
  if (keys.length === 0) {
    return [];
  }
  return listByKeys
    .runSync(lib.sql, {
      // One binding however many keys there are: a Durable Object's query takes at most 100.
      keysJson: JSON.stringify(keys.map(({ entityType, entityId }) => [entityType, entityId])),
    })
    .map((row) => projectEntity(lib, row));
}

export function libraryEntity(
  lib: LibraryDurableObject,
  entityType: Entity["entityType"],
  entityId: string,
): Entity | undefined {
  return entitiesByKeys(lib, [{ entityType, entityId }])[0];
}

export function entitiesByTypes(
  lib: LibraryDurableObject,
  types: readonly Entity["entityType"][],
): Entity[] {
  if (types.length === 0) {
    return [];
  }
  const placeholders = types.map(() => "?").join(", ");
  return [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at FROM entities
        WHERE deleted = 0 AND entity_type IN (${placeholders})`,
      ...types,
    ),
  ].map((row) => projectEntity(lib, row));
}

export function sourceFileSelect(lib: LibraryDurableObject, where = ""): string {
  return `SELECT source.source_file_id, source.source_id, source.user_id, source.kind,
                 source.filename, source.parent_source_file_id, source.cue_sheet_file_id,
                 source.cue_file_index, source.cue_file_name, source.blob_object_key AS object_key,
                 COALESCE(blob.media_type, 'application/octet-stream') AS media_type,
                 COALESCE(blob.byte_size, 0) AS byte_size, blob.sha256, blob.crc32,
                 source.media_info_json, source.created_at
            FROM source_files AS source
            JOIN entities AS entity
              ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
            LEFT JOIN media_blobs AS blob ON blob.object_key = source.blob_object_key
           WHERE 1 = 1 ${where}`;
}

export function audioVariantSelect(lib: LibraryDurableObject, where = ""): string {
  return `SELECT variant.variant_id, variant.user_id, variant.track_id, variant.purpose,
                 variant.format, variant.duration_ms, variant.blob_object_key AS object_key,
                 blob.media_type, blob.byte_size, blob.sha256, blob.crc32, variant.created_at
            FROM audio_variants AS variant
            JOIN entities AS entity
              ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
            JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
           WHERE 1 = 1 ${where}`;
}

export function imageVariantSelect(lib: LibraryDurableObject, where = ""): string {
  return `SELECT variant.variant_id, variant.user_id, variant.image_id, variant.purpose,
                 variant.format, variant.width, variant.height,
                 variant.blob_object_key AS object_key,
                 blob.media_type, blob.byte_size, blob.sha256, blob.crc32, variant.created_at
            FROM image_variants AS variant
            JOIN entities AS entity
              ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
            JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
           WHERE 1 = 1 ${where}`;
}

export function sourceFileEntity(
  lib: LibraryDurableObject,
  row: SourceFileRow,
  entity: EntityRow,
): Entity {
  const stored = row.media_info_json
    ? (JSON.parse(row.media_info_json) as { audio?: unknown; image?: unknown })
    : null;
  return EntitySchema.parse({
    entityType: "sourceFile",
    id: row.source_file_id,
    sourceId: row.source_id,
    userId: row.user_id,
    kind: row.kind,
    filename: row.filename,
    mediaType: row.media_type,
    byteSize: row.byte_size,
    sha256: row.sha256,
    crc32: row.crc32,
    objectKey: row.object_key,
    parentSourceFileId: row.parent_source_file_id,
    cueSheetFileId: row.cue_sheet_file_id,
    cueFileIndex: row.cue_file_index,
    cueFileName: row.cue_file_name,
    ...(stored?.audio ? { audio: stored.audio } : {}),
    ...(stored?.image ? { image: stored.image } : {}),
    revision: entity.revision,
    createdAt: row.created_at,
    updatedAt: new Date(entity.updated_at).toISOString(),
  });
}

export function audioVariantEntity(
  lib: LibraryDurableObject,
  row: AudioVariantRow,
  entity: EntityRow,
): Entity {
  return EntitySchema.parse({
    entityType: "audioVariant",
    id: row.variant_id,
    userId: row.user_id,
    trackId: row.track_id,
    purpose: row.purpose,
    format: row.format,
    mediaType: mediaTypeForAudioVariant(row.format, row.object_key, row.media_type),
    objectKey: row.object_key,
    byteSize: row.byte_size,
    sha256: row.sha256,
    crc32: row.crc32,
    durationMs: row.duration_ms,
    revision: entity.revision,
    createdAt: row.created_at,
    updatedAt: new Date(entity.updated_at).toISOString(),
  });
}

export function imageVariantEntity(
  lib: LibraryDurableObject,
  row: ImageVariantRow,
  entity: EntityRow,
): Entity {
  return EntitySchema.parse({
    entityType: "imageVariant",
    id: row.variant_id,
    userId: row.user_id,
    imageId: row.image_id,
    purpose: row.purpose,
    format: row.format,
    mediaType: row.media_type,
    objectKey: row.object_key,
    byteSize: row.byte_size,
    sha256: row.sha256,
    crc32: row.crc32,
    width: row.width,
    height: row.height,
    revision: entity.revision,
    createdAt: row.created_at,
    updatedAt: new Date(entity.updated_at).toISOString(),
  });
}

/** The images of the library, or only one of them, or those of some owners. */
export function storedImages(
  lib: LibraryDurableObject,
  only?: { imageId: string } | { ownerIds: readonly string[] },
): Map<string, Extract<Entity, { entityType: "image" }>> {
  const images = new Map<string, Extract<Entity, { entityType: "image" }>>();
  const rows = !only
    ? listImages.runSync(lib.sql)
    : "imageId" in only
      ? (() => {
          const row = getImage.runSync(lib.sql, {
            imageId: only.imageId,
          });
          return row ? [row] : [];
        })()
      : listImagesByOwners.runSync(lib.sql, {
          ownerIdsJson: JSON.stringify(only.ownerIds),
        });
  for (const image of rows) {
    const entity = EntitySchema.parse({
      entityType: "image",
      id: image.image_id,
      userId: image.user_id,
      name: image.name,
      owner: { type: image.owner_type, id: image.owner_id },
      role: image.role,
      sourceFileId: image.source_file_id,
      width: image.width,
      height: image.height,
      palette: {
        algorithm: image.palette_algorithm,
        dominant: image.dominant_color,
        accent: image.accent_color,
        swatches: JSON.parse(image.palette_swatches_json),
      },
      ...(image.placeholder ? { placeholder: image.placeholder } : {}),
      revision: image.revision,
      createdAt: image.created_at,
      updatedAt: new Date(image.updated_at).toISOString(),
    });
    if (entity.entityType === "image") {
      images.set(entity.id, entity);
    }
  }
  return images;
}

export function projectEntity(lib: LibraryDurableObject, row: EntityRow): Entity {
  if (row.entity_type === "sourceFile") {
    const sourceFile = getSourceFile.runSync(lib.sql, {
      sourceFileId: row.entity_id,
    });
    if (!sourceFile) {
      throw new Error(`Missing typed source file row: ${row.entity_id}`);
    }
    return sourceFileEntity(lib, sourceFile as SourceFileRow, row);
  }
  if (row.entity_type === "audioVariant") {
    const variant = getAudioVariant.runSync(lib.sql, {
      variantId: row.entity_id,
    });
    if (!variant) {
      throw new Error(`Missing typed audio variant row: ${row.entity_id}`);
    }
    return audioVariantEntity(lib, variant as AudioVariantRow, row);
  }
  if (row.entity_type === "imageVariant") {
    const variant = getImageVariant.runSync(lib.sql, {
      variantId: row.entity_id,
    });
    if (!variant) {
      throw new Error(`Missing typed image variant row: ${row.entity_id}`);
    }
    return imageVariantEntity(lib, variant as ImageVariantRow, row);
  }
  if (row.entity_type === "image") {
    const image = storedImages(lib, {
      imageId: row.entity_id,
    }).get(row.entity_id);
    if (!image) {
      throw new Error(`Missing typed image row: ${row.entity_id}`);
    }
    return image;
  }
  if (row.payload === null) {
    throw new Error(`Missing entity payload: ${row.entity_type}`);
  }
  const parsed = EntitySchema.parse({
    ...(JSON.parse(row.payload) as object),
    revision: row.revision,
    updatedAt: new Date(row.updated_at).toISOString(),
  });
  ensureOrderRows(lib, parsed);
  if (parsed.entityType === "playlist") {
    return EntitySchema.parse({
      ...parsed,
      entries: sortByOrder(
        parsed.entries,
        orderedIds(lib, parsed.entityType, parsed.id, "entries"),
      ),
    });
  }
  return parsed;
}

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

export function deleteStoredEntity(
  lib: LibraryDurableObject,
  entityType: Entity["entityType"],
  entityId: string,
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
}

export function materializeEntities(
  lib: LibraryDurableObject,
  command: TransformCommand,
  entities: unknown[],
  now: string,
): void {
  const priority = (candidate: unknown): number => {
    if (!candidate || typeof candidate !== "object" || !("entityType" in candidate)) {
      return 1;
    }
    const entityType = (candidate as { entityType: string }).entityType;
    if (entityType === "artist" || entityType === "album" || entityType === "playlist") {
      return 0;
    }
    if (entityType === "image") {
      return 2;
    }
    if (entityType === "audioVariant" || entityType === "imageVariant") {
      return 3;
    }
    return 1;
  };
  for (const candidate of entities.toSorted((left, right) => priority(left) - priority(right))) {
    const entity = EntitySchema.parse(candidate);
    const receipt = applyMutationInTransaction(
      lib,
      OfflineMutationEnvelopeSchema.parse({
        mutationId: uuidV7(),
        deviceId: command.itemId,
        userId: command.userId,
        baseRevision: currentRevision(lib),
        createdAt: now,
        operation: {
          type: "put",
          entityType: entity.entityType,
          entityId: entity.id,
          value: entity,
        },
      }),
      command.userId,
    ) as { outcome?: string };
    if (!["applied", "duplicate"].includes(receipt.outcome ?? "")) {
      throw new Error(`Failed to materialize ${entity.entityType}:${entity.id}`);
    }
  }
}

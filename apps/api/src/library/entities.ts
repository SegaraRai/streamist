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
import { currentRevision } from "./store.ts";
import { applyMutationInTransaction } from "./sync.ts";
import type {
  AudioVariantRow,
  EntityRow,
  ImageRow,
  ImageVariantRow,
  SourceFileRow,
} from "./types.ts";

export function activeEntities(lib: LibraryDurableObject): Entity[] {
  return [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities WHERE deleted = 0`,
    ),
  ].map((row) => projectEntity(lib, row));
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
  return [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities
        WHERE deleted = 0 AND (entity_type, entity_id) IN (
          SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
        )`,
      // One binding however many keys there are: a Durable Object's query takes at most 100.
      JSON.stringify(keys.map(({ entityType, entityId }) => [entityType, entityId])),
    ),
  ].map((row) => projectEntity(lib, row));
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
                 source.created_at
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
  for (const image of lib.sql.exec<ImageRow & { revision: number; updated_at: number }>(
    `SELECT image.image_id, image.owner_type, image.owner_id,
            json_extract(owner.payload, '$.userId') AS user_id,
            image.name, image.role, image.source_file_id, image.width, image.height,
            image.palette_algorithm, image.dominant_color, image.accent_color,
            image.palette_swatches_json, image.created_at, entity.revision, entity.updated_at
       FROM images AS image
       JOIN entities AS owner
         ON owner.entity_type = image.owner_type AND owner.entity_id = image.owner_id
       JOIN entities AS entity
         ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
      WHERE entity.deleted = 0 ${
        !only
          ? ""
          : "imageId" in only
            ? "AND image.image_id = ?"
            : "AND image.owner_id IN (SELECT value FROM json_each(?))"
      }`,
    ...(!only ? [] : ["imageId" in only ? only.imageId : JSON.stringify(only.ownerIds)]),
  )) {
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
    const sourceFile = [
      ...lib.sql.exec<SourceFileRow>(
        sourceFileSelect(lib, "AND entity.deleted = 0 AND source.source_file_id = ?"),
        row.entity_id,
      ),
    ][0];
    if (!sourceFile) {
      throw new Error(`Missing typed source file row: ${row.entity_id}`);
    }
    return sourceFileEntity(lib, sourceFile, row);
  }
  if (row.entity_type === "audioVariant") {
    const variant = [
      ...lib.sql.exec<AudioVariantRow>(
        audioVariantSelect(lib, "AND entity.deleted = 0 AND variant.variant_id = ?"),
        row.entity_id,
      ),
    ][0];
    if (!variant) {
      throw new Error(`Missing typed audio variant row: ${row.entity_id}`);
    }
    return audioVariantEntity(lib, variant, row);
  }
  if (row.entity_type === "imageVariant") {
    const variant = [
      ...lib.sql.exec<ImageVariantRow>(
        imageVariantSelect(lib, "AND entity.deleted = 0 AND variant.variant_id = ?"),
        row.entity_id,
      ),
    ][0];
    if (!variant) {
      throw new Error(`Missing typed image variant row: ${row.entity_id}`);
    }
    return imageVariantEntity(lib, variant, row);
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
    ![
      ...lib.sql.exec<{ present: number }>(
        "SELECT 1 AS present FROM track_analysis WHERE track_id = ?",
        entity.id,
      ),
    ][0]
  ) {
    // Tracks come only from transcoded sources, and the transcoder analyses every range.
    throw new Error(`Track ${entity.id} has no audio analysis`);
  }
  const typedMedia =
    entity.entityType === "image" ||
    entity.entityType === "sourceFile" ||
    entity.entityType === "audioVariant" ||
    entity.entityType === "imageVariant";
  lib.sql.exec(
    `INSERT INTO entities(entity_type, entity_id, payload, revision, deleted, updated_at)
     VALUES (?, ?, ?, ?, 0, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       payload = excluded.payload,
       revision = excluded.revision,
       deleted = 0,
       updated_at = excluded.updated_at`,
    entity.entityType,
    entity.id,
    typedMedia ? null : JSON.stringify(entity),
    revision,
    updatedAt,
  );
  if (
    entity.entityType === "sourceFile" ||
    entity.entityType === "audioVariant" ||
    entity.entityType === "imageVariant"
  ) {
    if (entity.objectKey) {
      lib.sql.exec(
        `INSERT INTO media_blobs(
           object_key, media_type, byte_size, sha256, crc32, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(object_key) DO UPDATE SET
           media_type = excluded.media_type,
           byte_size = excluded.byte_size,
           sha256 = COALESCE(excluded.sha256, media_blobs.sha256),
           crc32 = COALESCE(excluded.crc32, media_blobs.crc32),
           updated_at = excluded.updated_at`,
        entity.objectKey,
        entity.mediaType,
        entity.byteSize,
        entity.sha256,
        entity.crc32,
        entity.createdAt,
        updatedAt,
      );
    }
  }
  if (entity.entityType === "sourceFile") {
    lib.sql.exec(
      `INSERT INTO source_files(
         source_file_id, source_id, user_id, kind, filename, blob_object_key,
         parent_source_file_id, cue_sheet_file_id, cue_file_index, cue_file_name, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_file_id) DO UPDATE SET
         source_id = excluded.source_id,
         user_id = excluded.user_id,
         kind = excluded.kind,
         filename = excluded.filename,
         blob_object_key = excluded.blob_object_key,
         parent_source_file_id = excluded.parent_source_file_id,
         cue_sheet_file_id = excluded.cue_sheet_file_id,
         cue_file_index = excluded.cue_file_index,
         cue_file_name = excluded.cue_file_name`,
      entity.id,
      entity.sourceId,
      entity.userId,
      entity.kind,
      entity.filename,
      entity.objectKey,
      entity.parentSourceFileId,
      entity.cueSheetFileId,
      entity.cueFileIndex,
      entity.cueFileName,
      entity.createdAt,
    );
  } else if (entity.entityType === "audioVariant") {
    lib.sql.exec(
      `INSERT INTO audio_variants(
         variant_id, user_id, track_id, purpose, format, blob_object_key,
         duration_ms, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(variant_id) DO UPDATE SET
         user_id = excluded.user_id,
         track_id = excluded.track_id,
         purpose = excluded.purpose,
         format = excluded.format,
         blob_object_key = excluded.blob_object_key,
         duration_ms = excluded.duration_ms`,
      entity.id,
      entity.userId,
      entity.trackId,
      entity.purpose,
      entity.format,
      entity.objectKey,
      entity.durationMs,
      entity.createdAt,
    );
  } else if (entity.entityType === "imageVariant") {
    lib.sql.exec(
      `INSERT INTO image_variants(
         variant_id, user_id, image_id, purpose, format, blob_object_key,
         width, height, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(variant_id) DO UPDATE SET
         user_id = excluded.user_id,
         image_id = excluded.image_id,
         purpose = excluded.purpose,
         format = excluded.format,
         blob_object_key = excluded.blob_object_key,
         width = excluded.width,
         height = excluded.height`,
      entity.id,
      entity.userId,
      entity.imageId,
      entity.purpose,
      entity.format,
      entity.objectKey,
      entity.width,
      entity.height,
      entity.createdAt,
    );
  }
  if (entity.entityType === "image") {
    lib.sql.exec(
      `INSERT INTO images(
         image_id, owner_type, owner_id, name, role, source_file_id,
         width, height, palette_algorithm, dominant_color, accent_color,
         palette_swatches_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(image_id) DO UPDATE SET
         owner_type = excluded.owner_type,
         owner_id = excluded.owner_id,
         name = excluded.name,
         role = excluded.role,
         source_file_id = excluded.source_file_id,
         width = excluded.width,
         height = excluded.height,
         palette_algorithm = excluded.palette_algorithm,
         dominant_color = excluded.dominant_color,
         accent_color = excluded.accent_color,
         palette_swatches_json = excluded.palette_swatches_json`,
      entity.id,
      entity.owner.type,
      entity.owner.id,
      entity.name,
      entity.role,
      entity.sourceFileId,
      entity.width,
      entity.height,
      entity.palette.algorithm,
      entity.palette.dominant,
      entity.palette.accent,
      JSON.stringify(entity.palette.swatches),
      entity.createdAt,
    );
  }
  replaceOrderRows(lib, entity);
}

export function deleteStoredEntity(
  lib: LibraryDurableObject,
  entityType: Entity["entityType"],
  entityId: string,
): void {
  if (entityType === "image") {
    lib.sql.exec("DELETE FROM images WHERE image_id = ?", entityId);
  }
  if (entityType === "sourceFile") {
    lib.sql.exec("DELETE FROM source_file_tags WHERE source_file_id = ?", entityId);
  }
  lib.sql.exec(
    "DELETE FROM profile_visibility_rules WHERE subject_type = ? AND subject_id = ?",
    entityType,
    entityId,
  );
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

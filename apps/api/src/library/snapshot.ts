import { EntitySchema, type Entity, type PublicLibraryEntity } from "@streamist/core";

import { jsonError } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import {
  audioVariantEntity,
  audioVariantSelect,
  imageVariantEntity,
  imageVariantSelect,
  projectEntity,
  sourceFileEntity,
  sourceFileSelect,
} from "./entities.ts";
import { nativeMediaEntities, nativeMediaResponse } from "./media.ts";
import { sortByOrder } from "./ordering.ts";
import { projectedLibrary, requestedProfile } from "./profiles.ts";
import { publicLibrarySnapshot } from "./public-library.ts";
import {
  KV_VALUE_SAFE_BYTES,
  SNAPSHOT_CACHE_TTL_SECONDS,
  SNAPSHOT_CACHE_VERSION,
  type AudioVariantRow,
  type EntityRow,
  type ImageRow,
  type ImageVariantRow,
  type SnapshotLoadResult,
  type SnapshotOrderedRelationRow,
  type SnapshotOrderGroupRow,
  type SourceFileRow,
  type StoredSnapshotEnvelope,
} from "./types.ts";

export function currentSnapshotState(lib: LibraryDurableObject): {
  revision: number;
  updatedAt: number;
} {
  const row = [
    ...lib.sql.exec<{ revision: number; updated_at: number }>(
      "SELECT revision, updated_at FROM library_state WHERE singleton = 1",
    ),
  ][0];
  return { revision: row?.revision ?? 0, updatedAt: row?.updated_at ?? 0 };
}

export function entityExists(
  lib: LibraryDurableObject,
  entityType: string,
  entityId: string,
): boolean {
  return (
    [
      ...lib.sql.exec<{ present: number }>(
        `SELECT 1 AS present FROM entities
          WHERE entity_type = ? AND entity_id = ? AND deleted = 0
          LIMIT 1`,
        entityType,
        entityId,
      ),
    ][0]?.present === 1
  );
}

export async function serveSnapshot(
  lib: LibraryDurableObject,
  request: Request,
): Promise<Response> {
  const startedAt = performance.now();
  const userId = new URL(request.url).searchParams.get("userId");
  if (!userId) {
    return jsonError("Missing library owner", 400);
  }
  const profile = requestedProfile(
    lib,
    request,
    request.headers.get("x-streamist-owner-name") ?? undefined,
  );
  const state = currentSnapshotState(lib);
  const revision = state.revision;
  if (profile.kind === "managed") {
    const entities = nativeMediaEntities(lib, projectedLibrary(lib, profile), request);
    return snapshotResponse(
      lib,
      JSON.stringify({ ok: true, data: { revision, entities } }),
      "profile",
      revision,
      startedAt,
      profile.id,
    );
  }
  const prefix = `user:${userId}:library-snapshot:v${SNAPSHOT_CACHE_VERSION}`;
  const generation = `${revision}-${state.updatedAt}`;
  const deliveryKey = `${prefix}:delivery:${generation}`;
  if (lib.deliveredSnapshotCache?.key === deliveryKey) {
    return snapshotResponse(
      lib,
      nativeMediaResponse(lib, lib.deliveredSnapshotCache.response, request),
      "memory",
      revision,
      startedAt,
      profile.id,
    );
  }

  const inFlight =
    lib.deliveredSnapshotInFlight?.key === deliveryKey
      ? lib.deliveredSnapshotInFlight.value
      : loadDeliveredSnapshot(lib, prefix, deliveryKey, generation, revision);
  lib.deliveredSnapshotInFlight = { key: deliveryKey, value: inFlight };
  try {
    const loaded = await inFlight;
    return snapshotResponse(
      lib,
      nativeMediaResponse(lib, loaded.response, request),
      loaded.source,
      revision,
      startedAt,
      profile.id,
    );
  } finally {
    if (lib.deliveredSnapshotInFlight?.value === inFlight) {
      lib.deliveredSnapshotInFlight = null;
    }
  }
}

export async function loadDeliveredSnapshot(
  lib: LibraryDurableObject,
  prefix: string,
  deliveryKey: string,
  generation: string,
  revision: number,
): Promise<SnapshotLoadResult> {
  const delivered = await lib.env.LIBRARY_CACHE.get(deliveryKey, {
    type: "text",
    cacheTtl: 300,
  });
  if (delivered) {
    lib.deliveredSnapshotCache = { key: deliveryKey, response: delivered };
    return { response: delivered, source: "kv-raw" };
  }

  const storedKey = `${prefix}:raw:${generation}`;
  const stored = await lib.env.LIBRARY_CACHE.get<StoredSnapshotEnvelope>(storedKey, {
    type: "json",
    cacheTtl: 300,
  });
  let entities: PublicLibraryEntity[];
  let source: "kv-raw" | "origin";
  if (stored) {
    const parsed = JSON.parse(stored.response) as {
      data?: { entities?: PublicLibraryEntity[] };
    };
    entities = parsed.data?.entities ?? [];
    source = "kv-raw";
  } else {
    const snapshot = publicLibrarySnapshot(lib);
    entities = snapshot.entities;
    source = "origin";
    const response = JSON.stringify({ ok: true, data: { revision, entities } });
    const envelope = JSON.stringify({ response });
    if (new TextEncoder().encode(envelope).byteLength <= KV_VALUE_SAFE_BYTES) {
      lib.ctx.waitUntil(
        lib.env.LIBRARY_CACHE.put(storedKey, envelope, {
          expirationTtl: SNAPSHOT_CACHE_TTL_SECONDS,
        }),
      );
    }
  }

  const response = JSON.stringify({ ok: true, data: { revision, entities } });
  lib.deliveredSnapshotCache = { key: deliveryKey, response };
  if (new TextEncoder().encode(response).byteLength <= KV_VALUE_SAFE_BYTES) {
    lib.ctx.waitUntil(
      lib.env.LIBRARY_CACHE.put(deliveryKey, response, {
        expirationTtl: SNAPSHOT_CACHE_TTL_SECONDS,
      }),
    );
  }
  return { response, source };
}

export function snapshotResponse(
  lib: LibraryDurableObject,
  body: string,
  source: string,
  revision: number,
  startedAt: number,
  profileId: string,
): Response {
  return new Response(body, {
    headers: {
      "cache-control": "private, no-store",
      "content-type": "application/json; charset=utf-8",
      "server-timing": `snapshot;dur=${(performance.now() - startedAt).toFixed(1)}`,
      "x-streamist-snapshot-cache": source,
      "x-streamist-revision": String(revision),
      "x-streamist-profile-id": profileId,
    },
  });
}

export function storedEntities(lib: LibraryDurableObject): Entity[] {
  return [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
       FROM entities WHERE deleted = 0 ORDER BY revision, entity_id`,
    ),
  ].map((row) => projectEntity(lib, row));
}

export function snapshotEntities(lib: LibraryDurableObject): Entity[] {
  const rows = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
       FROM entities WHERE deleted = 0 ORDER BY revision, entity_id`,
    ),
  ];
  const images = new Map(
    [
      ...lib.sql.exec<ImageRow>(
        `SELECT image.image_id, image.owner_type, image.owner_id,
                json_extract(owner.payload, '$.userId') AS user_id,
                image.name, image.role, image.source_file_id, image.width, image.height,
                image.palette_algorithm, image.dominant_color, image.accent_color,
                image.palette_swatches_json, image.created_at
           FROM images AS image
           JOIN entities AS owner
             ON owner.entity_type = image.owner_type AND owner.entity_id = image.owner_id
          JOIN entities AS image_entity
            ON image_entity.entity_type = 'image' AND image_entity.entity_id = image.image_id
          WHERE image_entity.deleted = 0 AND owner.deleted = 0`,
      ),
    ].map((image) => [image.image_id, image] as const),
  );
  const sourceFiles = new Map(
    [...lib.sql.exec<SourceFileRow>(sourceFileSelect(lib, "AND entity.deleted = 0"))].map(
      (sourceFile) => [sourceFile.source_file_id, sourceFile] as const,
    ),
  );
  const audioVariants = new Map(
    [...lib.sql.exec<AudioVariantRow>(audioVariantSelect(lib, "AND entity.deleted = 0"))].map(
      (variant) => [variant.variant_id, variant] as const,
    ),
  );
  const imageVariants = new Map(
    [...lib.sql.exec<ImageVariantRow>(imageVariantSelect(lib, "AND entity.deleted = 0"))].map(
      (variant) => [variant.variant_id, variant] as const,
    ),
  );
  const orderGroups = new Set(
    [
      ...lib.sql.exec<SnapshotOrderGroupRow>(
        `SELECT owner_type, owner_id, field FROM ordered_relation_groups
          WHERE field = 'entries'`,
      ),
    ].map((row) => `${row.owner_type}:${row.owner_id}:${row.field}`),
  );
  const orderedIds = new Map<string, string[]>();
  for (const row of lib.sql.exec<SnapshotOrderedRelationRow>(
    `SELECT owner_type, owner_id, field, item_id, position FROM ordered_relations
      WHERE field = 'entries' ORDER BY owner_type, owner_id, field, position`,
  )) {
    const key = `${row.owner_type}:${row.owner_id}:${row.field}`;
    const ids = orderedIds.get(key) ?? [];
    ids.push(row.item_id);
    orderedIds.set(key, ids);
  }

  return rows.map((row) => {
    if (row.entity_type === "sourceFile") {
      const sourceFile = sourceFiles.get(row.entity_id);
      if (!sourceFile) {
        throw new Error(`Missing typed source file row: ${row.entity_id}`);
      }
      return sourceFileEntity(lib, sourceFile, row);
    }
    if (row.entity_type === "audioVariant") {
      const variant = audioVariants.get(row.entity_id);
      if (!variant) {
        throw new Error(`Missing typed audio variant row: ${row.entity_id}`);
      }
      return audioVariantEntity(lib, variant, row);
    }
    if (row.entity_type === "imageVariant") {
      const variant = imageVariants.get(row.entity_id);
      if (!variant) {
        throw new Error(`Missing typed image variant row: ${row.entity_id}`);
      }
      return imageVariantEntity(lib, variant, row);
    }
    if (row.entity_type === "image") {
      const image = images.get(row.entity_id);
      if (!image) {
        throw new Error(`Missing typed image row: ${row.entity_id}`);
      }
      return EntitySchema.parse({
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
        revision: row.revision,
        createdAt: image.created_at,
        updatedAt: new Date(row.updated_at).toISOString(),
      });
    }
    if (row.payload === null) {
      throw new Error(`Missing entity payload: ${row.entity_type}`);
    }
    const parsed = EntitySchema.parse({
      ...(JSON.parse(row.payload) as object),
      revision: row.revision,
      updatedAt: new Date(row.updated_at).toISOString(),
    });
    if (parsed.entityType !== "playlist") {
      return parsed;
    }
    const orderKey = `${parsed.entityType}:${parsed.id}:entries`;
    return orderGroups.has(orderKey)
      ? {
          ...parsed,
          entries: sortByOrder(parsed.entries, orderedIds.get(orderKey) ?? []),
        }
      : parsed;
  });
}

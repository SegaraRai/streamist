import {
  LibraryImportBatchSchema,
  type LibraryImportEntity,
  type LibraryImportResult,
} from "@streamist/core/ingest";
import { entityKey, tagNameKey, type EntityKey } from "@streamist/core/library";
import { LIMITS, imageLimit } from "@streamist/core/limits";
import { z } from "zod";

import { safeObjectKey } from "../utils.ts";
import { storeTrackAnalysis } from "./analysis.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { persistEntity } from "./entity-writes.ts";
import { storeSourceFileTags } from "./ingest.ts";
import getImportBatch from "./queries/import/get-import-batch.sql";
import hasTrackAnalysis from "./queries/import/has-track-analysis.sql";
import insertImportBatch from "./queries/import/insert-import-batch.sql";
import listAttachments from "./queries/import/list-attachments.sql";
import listImages from "./queries/import/list-images.sql";
import listLiveTags from "./queries/import/list-live-tags.sql";
import listRecordsOfOtherTypes from "./queries/import/list-records-of-other-types.sql";
import { fail, ok, type LibraryResult } from "./result.ts";
import { entityExists } from "./snapshot.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";

/** Returns the entity keys referenced by `entity` that must exist before it is persisted. */
function references(entity: LibraryImportEntity): EntityKey[] {
  const credits = (list: readonly { artistId: string }[]) =>
    list.map(({ artistId }) => entityKey("artist", artistId));
  const tags = (tagIds: readonly string[]) => tagIds.map((id) => entityKey("tag", id));
  switch (entity.entityType) {
    case "album":
      return [...credits(entity.credits), ...tags(entity.tagIds)];
    case "track":
      return [
        entityKey("album", entity.albumId),
        entityKey("sourceFile", entity.sourceFileId),
        ...credits(entity.credits),
        ...tags(entity.tagIds),
      ];
    case "playlist":
      return entity.entries.map(({ trackId }) => entityKey("track", trackId));
    case "image":
      return [
        entityKey(entity.owner.type, entity.owner.id),
        entityKey("sourceFile", entity.sourceFileId),
      ];
    case "attachment":
      return [entityKey("album", entity.albumId), entityKey("sourceFile", entity.sourceFileId)];
    case "sourceFile":
      return [
        entityKey("source", entity.sourceId),
        ...[entity.parentSourceFileId, entity.cueSheetFileId].flatMap((id) =>
          id ? [entityKey("sourceFile", id)] : [],
        ),
      ];
    case "audioVariant":
      return [entityKey("track", entity.trackId)];
    case "imageVariant":
      return [entityKey("image", entity.imageId)];
    default:
      return [];
  }
}

/** Returns R2 media object references and declared byte sizes for `entity`. */
function mediaObjects(entity: LibraryImportEntity): { objectKey: string; byteSize: number }[] {
  if (
    (entity.entityType === "sourceFile" && entity.objectKey) ||
    entity.entityType === "audioVariant" ||
    entity.entityType === "imageVariant"
  ) {
    return [
      {
        objectKey: entity.objectKey!,
        byteSize: entity.byteSize,
      },
    ];
  }
  return [];
}

/** Topologically sorts batch entities so dependencies precede dependents, or returns any dependency cycle. */
function dependencyOrder(
  entities: readonly LibraryImportEntity[],
): { ordered: LibraryImportEntity[] } | { cycle: EntityKey[] } {
  const byKey = new Map(
    entities.map((entity) => [entityKey(entity.entityType, entity.id), entity]),
  );
  const state = new Map<EntityKey, "visiting" | "done">();
  const ordered: LibraryImportEntity[] = [];
  const path: EntityKey[] = [];
  const visit = (current: EntityKey): EntityKey[] | null => {
    if (state.get(current) === "done") {
      return null;
    }
    if (state.get(current) === "visiting") {
      return [...path.slice(path.indexOf(current)), current];
    }
    state.set(current, "visiting");
    path.push(current);
    const entity = byKey.get(current)!;
    for (const reference of references(entity)) {
      if (byKey.has(reference)) {
        const cycle = visit(reference);
        if (cycle) {
          return cycle;
        }
      }
    }
    path.pop();
    state.set(current, "done");
    ordered.push(entity);
    return null;
  };
  for (const current of byKey.keys()) {
    const cycle = visit(current);
    if (cycle) {
      return { cycle };
    }
  }
  return { ordered };
}

/** Validates referential integrity, ownership, and limits for an import batch; returns one error string per violation. */
function problems(
  lib: LibraryDurableObject,
  userId: string,
  batch: z.infer<typeof LibraryImportBatchSchema>,
): string[] {
  const found: string[] = [];
  const inBatch = new Set<EntityKey>();
  for (const entity of batch.entities) {
    const current = entityKey(entity.entityType, entity.id);
    if (inBatch.has(current)) {
      found.push(`${current} appears more than once`);
    }
    inBatch.add(current);
    if (entity.userId !== userId) {
      found.push(`${current} belongs to another user`);
    }
    for (const { objectKey } of mediaObjects(entity)) {
      if (!safeObjectKey(userId, objectKey)) {
        found.push(`${current} names object ${objectKey} outside users/${userId}/`);
      }
    }
  }
  for (const record of listRecordsOfOtherTypes.runSync(lib.sql, {
    keysJson: JSON.stringify(batch.entities.map(({ entityType, id }) => [entityType, id])),
  })) {
    found.push(`The ID ${record.id} is that of a ${record.type}`);
  }
  const exists = (reference: EntityKey) => {
    const [entityType, id] = reference.split(":") as [string, string];
    return inBatch.has(reference) || entityExists(lib, entityType, id);
  };
  for (const entity of batch.entities) {
    for (const reference of references(entity)) {
      if (!exists(reference)) {
        found.push(`${entityKey(entity.entityType, entity.id)} names missing ${reference}`);
      }
    }
  }
  const analysed = new Set(batch.trackAnalyses.map(({ trackId }) => trackId));
  for (const { trackId } of batch.trackAnalyses) {
    if (!exists(entityKey("track", trackId))) {
      found.push(`The analysis of missing track:${trackId} has no track`);
    }
  }
  for (const entity of batch.entities) {
    if (
      entity.entityType === "track" &&
      !analysed.has(entity.id) &&
      !hasTrackAnalysis.runSync(lib.sql, {
        trackId: entity.id,
      })
    ) {
      // Playback, loudness and the waveform all rely on it.
      found.push(`${entityKey("track", entity.id)} has no audio analysis`);
    }
  }
  found.push(...limitProblems(lib, batch.entities));
  for (const { sourceFileId } of batch.sourceFileTags) {
    if (!exists(entityKey("sourceFile", sourceFileId))) {
      found.push(`The tags of missing sourceFile:${sourceFileId} have no source file`);
    }
  }
  return found;
}

/** Verifies tag name uniqueness and per-owner image/attachment limits for an import batch. */
function limitProblems(
  lib: LibraryDurableObject,
  entities: readonly LibraryImportEntity[],
): string[] {
  const found: string[] = [];
  const replaced = new Set(entities.map((entity) => entityKey(entity.entityType, entity.id)));
  const tags = new Map<string, string>();
  const libraryTags = listLiveTags.runSync(lib.sql);
  for (const tag of [
    ...libraryTags
      .filter(({ id }) => !replaced.has(entityKey("tag", id)))
      .map(({ id, name }) => ({
        id,
        name,
      })),
    ...entities.filter((entity) => entity.entityType === "tag"),
  ]) {
    const nameKey = tagNameKey(tag.name);
    const other = tags.get(nameKey);
    if (other) {
      found.push(`${entityKey("tag", tag.id)} has the name of ${entityKey("tag", other)}`);
    }
    tags.set(nameKey, tag.id);
  }
  if (tags.size > LIMITS.tags) {
    found.push(`The library would have more than ${LIMITS.tags} tags`);
  }
  const images = new Map<EntityKey, number>();
  const libraryImages = listImages.runSync(lib.sql);
  for (const image of [
    ...libraryImages
      .filter(({ image_id }) => !replaced.has(entityKey("image", image_id)))
      .map(({ owner_type, owner_id }) => ({
        type: owner_type,
        id: owner_id!,
      })),
    ...entities.flatMap((entity) => (entity.entityType === "image" ? [entity.owner] : [])),
  ]) {
    const owner = entityKey(image.type, image.id);
    images.set(owner, (images.get(owner) ?? 0) + 1);
  }
  const attachments = new Map<string, number>();
  const attached = listAttachments.runSync(lib.sql);
  for (const albumId of [
    ...attached.flatMap(({ attachment_id, album_id }) =>
      replaced.has(entityKey("attachment", attachment_id)) ? [] : [album_id],
    ),
    ...entities.flatMap((entity) => (entity.entityType === "attachment" ? [entity.albumId] : [])),
  ]) {
    attachments.set(albumId, (attachments.get(albumId) ?? 0) + 1);
  }
  for (const [albumId, count] of attachments) {
    // Allow existing albums that already exceeded the manual cap via an earlier import, as long as count does not grow.
    if (
      count > LIMITS.albumAttachments &&
      count > attached.filter(({ album_id }) => album_id === albumId).length
    ) {
      found.push(
        `${entityKey("album", albumId)} would have ${count} attachments; the limit is ${LIMITS.albumAttachments}`,
      );
    }
  }
  for (const [owner, count] of images) {
    const limit = imageLimit(owner.split(":")[0] as Parameters<typeof imageLimit>[0]);
    if (count > limit) {
      found.push(`${owner} would have ${count} images; the limit is ${limit}`);
    }
  }
  return found;
}

/** Verifies that every media object referenced by `entities` exists in R2 with the declared byte size. */
async function missingObjects(
  lib: LibraryDurableObject,
  entities: readonly LibraryImportEntity[],
): Promise<string[]> {
  const objects = entities.flatMap(mediaObjects);
  const found: string[] = [];
  for (let start = 0; start < objects.length; start += 50) {
    const heads = await Promise.all(
      objects
        .slice(start, start + 50)
        .map(async (object) => ({ ...object, stored: await lib.env.MEDIA.head(object.objectKey) })),
    );
    for (const { objectKey, byteSize, stored } of heads) {
      if (!stored) {
        found.push(`Object ${objectKey} is not stored`);
      } else if (stored.size !== byteSize) {
        found.push(`Object ${objectKey} has ${stored.size} bytes, not ${byteSize}`);
      }
    }
  }
  return found;
}

/**
 * Applies an import batch atomically as a single library revision without emitting sync events,
 * causing clients to perform a full snapshot reload instead of replaying per-entity events.
 */
export async function importLibraryBatch(
  lib: LibraryDurableObject,
  request: { batchId: string; userId: string; batch: unknown },
): Promise<LibraryResult<LibraryImportResult>> {
  const applied = () =>
    getImportBatch.runSync(lib.sql, {
      batchId: request.batchId,
    });
  const previous = applied();
  if (previous) {
    return ok({
      outcome: "duplicate",
      revision: previous.end_revision,
      count: previous.entity_count,
    });
  }
  const parsed = LibraryImportBatchSchema.safeParse(request.batch);
  if (!parsed.success) {
    return fail(400, "Invalid import batch", z.treeifyError(parsed.error));
  }
  const batch = parsed.data;
  const order = dependencyOrder(batch.entities);
  const refused = [
    ...problems(lib, request.userId, batch),
    ...("cycle" in order
      ? [`Entities name each other in a cycle: ${order.cycle.join(" → ")}`]
      : []),
  ];
  if (!refused.length) {
    refused.push(...(await missingObjects(lib, batch.entities)));
  }
  if (refused.length || "cycle" in order) {
    return fail(400, "Import batch was refused", { errors: refused.slice(0, 100) });
  }
  // The checks above awaited object reads; another request may have applied the batch since.
  const raced = applied();
  if (raced) {
    return ok({
      outcome: "duplicate",
      revision: raced.end_revision,
      count: raced.entity_count,
    });
  }
  // Re-check referential integrity in case referenced entities were deleted during the R2 HEAD checks.
  const outdated = problems(lib, request.userId, batch);
  if (outdated.length > 0) {
    return fail(400, "Import batch was refused", {
      errors: outdated.slice(0, 100),
    });
  }
  const revision = currentRevision(lib) + 1;
  try {
    lib.ctx.storage.transactionSync(() => {
      const now = Date.now();
      for (const { trackId, analysis } of batch.trackAnalyses) {
        storeTrackAnalysis(lib, trackId, analysis, now);
      }
      for (const entity of order.ordered) {
        persistEntity(lib, { ...entity, revision }, revision, Date.parse(entity.updatedAt));
      }
      for (const { sourceFileId, tags } of batch.sourceFileTags) {
        storeSourceFileTags(lib, sourceFileId, tags);
      }
      setLibraryRevision(lib, revision, now);
      insertImportBatch.runSync(lib.sql, {
        batchId: request.batchId,
        endRevision: revision,
        entityCount: batch.entities.length,
        appliedAt: now,
      });
    });
  } catch (error) {
    // Database-level constraint violation (e.g., duplicate artwork role on an album).
    return fail(409, `Import batch conflicts with the library: ${String(error)}`);
  }
  return ok({
    outcome: "applied",
    revision,
    count: batch.entities.length,
  });
}

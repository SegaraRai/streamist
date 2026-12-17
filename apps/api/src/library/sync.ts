import {
  EntitySchema,
  MutationReceiptSchema,
  OfflineMutationEnvelopeSchema,
  PushMutationsRequestSchema,
  type Entity,
  type OfflineMutationEnvelope,
  type PublicLibraryEntity,
} from "@streamist/core";
import { z } from "zod";

import { SYNC_DELTA_LIMIT, hasCompleteSyncHistory } from "../sync/sync-history.ts";
import { analysisChangesAfter } from "./analysis.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import {
  audioVariantEntity,
  audioVariantSelect,
  deleteStoredEntity,
  imageVariantEntity,
  imageVariantSelect,
  persistEntity,
  sourceFileEntity,
  sourceFileSelect,
} from "./entities.ts";
import { nativeMediaEntities } from "./media.ts";
import { applyReorder } from "./ordering.ts";
import { projectedLibrary, requestedProfile } from "./profiles.ts";
import { publicLibrarySnapshot } from "./public-library.ts";
import { fail, ok } from "./result.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";
import type {
  AudioVariantRow,
  EntityRow,
  ImageVariantRow,
  LibraryCaller,
  ReceiptRow,
  SourceFileRow,
  SyncEventRow,
} from "./types.ts";

const RECEIPT_RETENTION_MILLIS = 30 * 24 * 60 * 60 * 1_000;

/**
 * Drops history nothing reads any more: changes too old for a delta, and receipts of mutations
 * too old to be retried. A later retry is still not applied twice, because its base revision
 * has passed.
 */
export function pruneSyncHistory(lib: LibraryDurableObject, now = Date.now()): void {
  const oldest = currentRevision(lib) - SYNC_DELTA_LIMIT;
  lib.sql.exec("DELETE FROM sync_events WHERE revision <= ?", oldest);
  lib.sql.exec("DELETE FROM analysis_changes WHERE revision <= ?", oldest);
  lib.sql.exec(
    "DELETE FROM mutation_receipts WHERE created_at < ?",
    now - RECEIPT_RETENTION_MILLIS,
  );
}

export function pullChanges(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  cursor: {
    after?: string | undefined;
    limit?: string | undefined;
  },
) {
  const rawAfter = Number(cursor.after ?? 0);
  if (!Number.isSafeInteger(rawAfter) || rawAfter < 0) {
    return fail(400, "Invalid revision cursor");
  }
  const revision = currentRevision(lib);
  const changed = revision > rawAfter;
  const profile = requestedProfile(lib, caller);
  if (profile.kind === "managed") {
    return ok({
      mode: "snapshot",
      entities: changed ? nativeMediaEntities(projectedLibrary(lib, profile), caller) : [],
      deleted: [],
      revision,
      changed,
    });
  }
  if (!changed) {
    return ok({
      mode: "delta",
      entities: [],
      deleted: [],
      revision,
      changed: false,
    });
  }
  const rawLimit = Number(cursor.limit ?? 250);
  const limit =
    Number.isSafeInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, SYNC_DELTA_LIMIT) : 250;
  const events = [
    ...lib.sql.exec<SyncEventRow>(
      `SELECT revision, operation FROM sync_events
        WHERE revision > ? ORDER BY revision LIMIT ?`,
      rawAfter,
      limit + 1,
    ),
  ];
  const snapshot = publicLibrarySnapshot(lib);
  const completeHistory = hasCompleteSyncHistory(events, rawAfter, revision);
  let mode: "delta" | "snapshot" = events.length > limit || !completeHistory ? "snapshot" : "delta";
  const changedKeys = new Set<string>();
  const deleted = new Map<
    string,
    { entityType: "album" | "artist" | "image" | "playlist" | "tag" | "track"; id: string }
  >();
  const publicTypes = new Set(["album", "artist", "image", "playlist", "tag", "track"]);
  const imagesOf = (column: "image_id" | "source_file_id", id: string) => [
    ...lib.sql.exec<{ id: string; owner_type: string; owner_id: string }>(
      `SELECT image_id AS id, owner_type, owner_id FROM images WHERE ${column} = ?`,
      id,
    ),
  ];
  const publicByKey = new Map<string, PublicLibraryEntity>(
    snapshot.entities.map((entity) => [`${entity.entityType}:${entity.id}`, entity] as const),
  );
  const addPublic = (entityType: string, entityId: string) => {
    if (publicTypes.has(entityType)) {
      changedKeys.add(`${entityType}:${entityId}`);
    }
  };
  if (mode === "delta") {
    for (const event of events) {
      const operation = JSON.parse(event.operation) as OfflineMutationEnvelope["operation"];
      if (operation.type === "reorder") {
        addPublic(operation.entityType, operation.entityId);
        continue;
      }
      if (operation.type === "delete" && publicTypes.has(operation.entityType)) {
        if (operation.entityType === "image" || operation.entityType !== "track") {
          mode = "snapshot";
          break;
        }
        deleted.set(`${operation.entityType}:${operation.entityId}`, {
          entityType: operation.entityType,
          id: operation.entityId,
        });
        continue;
      }
      if (operation.type === "put" && publicTypes.has(operation.entityType)) {
        addPublic(operation.entityType, operation.entityId);
        if (operation.entityType === "image") {
          const image = EntitySchema.parse(operation.value);
          if (image.entityType === "image") {
            addPublic(image.owner.type, image.owner.id);
          }
        }
        continue;
      }
      const dependency =
        operation.type === "put"
          ? EntitySchema.parse(operation.value)
          : storedEntityIncludingDeleted(lib, operation.entityType, operation.entityId);
      if (!dependency) {
        mode = "snapshot";
        break;
      }
      if (dependency.entityType === "audioVariant") {
        addPublic("track", dependency.trackId);
      }
      if (dependency.entityType === "imageVariant") {
        addPublic("image", dependency.imageId);
        for (const image of imagesOf("image_id", dependency.imageId)) {
          addPublic(image.owner_type, image.owner_id);
        }
      }
      if (dependency.entityType === "sourceFile") {
        for (const track of lib.sql.exec<{ id: string }>(
          `SELECT entity_id AS id FROM entities
            WHERE entity_type = 'track' AND deleted = 0
              AND json_extract(payload, '$.sourceFileId') = ?`,
          dependency.id,
        )) {
          addPublic("track", track.id);
        }
        for (const image of imagesOf("source_file_id", dependency.id)) {
          addPublic("image", image.id);
          addPublic(image.owner_type, image.owner_id);
        }
      }
    }
  }
  if (mode === "delta") {
    for (const change of analysisChangesAfter(lib, rawAfter)) {
      addPublic(change.entityType, change.entityId);
    }
  }
  const selected =
    mode === "snapshot"
      ? snapshot.entities
      : [...changedKeys].flatMap((key) => {
          const entity = publicByKey.get(key);
          return entity ? [entity] : [];
        });
  return ok({
    mode,
    entities: nativeMediaEntities(selected, caller),
    deleted: mode === "snapshot" ? [] : [...deleted.values()],
    revision,
    changed,
  });
}

export function storedEntityIncludingDeleted(
  lib: LibraryDurableObject,
  entityType: string,
  entityId: string,
): Entity | null {
  const row = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at FROM entities
        WHERE entity_type = ? AND entity_id = ? LIMIT 1`,
      entityType,
      entityId,
    ),
  ][0];
  if (!row || row.entity_type === "image") {
    return null;
  }
  if (row.entity_type === "sourceFile") {
    const source = [
      ...lib.sql.exec<SourceFileRow>(
        sourceFileSelect(lib, "AND source.source_file_id = ?"),
        row.entity_id,
      ),
    ][0];
    return source ? sourceFileEntity(lib, source, row) : null;
  }
  if (row.entity_type === "audioVariant") {
    const variant = [
      ...lib.sql.exec<AudioVariantRow>(
        audioVariantSelect(lib, "AND variant.variant_id = ?"),
        row.entity_id,
      ),
    ][0];
    return variant ? audioVariantEntity(lib, variant, row) : null;
  }
  if (row.entity_type === "imageVariant") {
    const variant = [
      ...lib.sql.exec<ImageVariantRow>(
        imageVariantSelect(lib, "AND variant.variant_id = ?"),
        row.entity_id,
      ),
    ][0];
    return variant ? imageVariantEntity(lib, variant, row) : null;
  }
  if (row.payload === null) {
    return null;
  }
  return EntitySchema.parse({
    ...(JSON.parse(row.payload) as object),
    revision: row.revision,
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

export function pushMutations(lib: LibraryDurableObject, caller: LibraryCaller, body: unknown) {
  const { userId } = caller;
  const parsed = PushMutationsRequestSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "Invalid request", z.treeifyError(parsed.error));
  }
  const receipts: unknown[] = [];
  for (const candidate of parsed.data.mutations) {
    const mutation = OfflineMutationEnvelopeSchema.parse(candidate);
    if (mutation.userId !== userId) {
      receipts.push({
        mutationId: mutation.mutationId,
        outcome: "rejected",
        revision: currentRevision(lib),
        eventId: null,
        errorCode: "owner_mismatch",
      });
      continue;
    }
    try {
      receipts.push(applyMutation(lib, mutation, userId));
    } catch {
      receipts.push({
        mutationId: mutation.mutationId,
        outcome: "rejected",
        revision: currentRevision(lib),
        eventId: null,
        errorCode: "invalid_operation",
      });
    }
  }
  return ok({
    receipts: receipts.map((receipt) => MutationReceiptSchema.parse(receipt)),
    revision: currentRevision(lib),
  });
}

export function applyMutation(
  lib: LibraryDurableObject,
  mutation: OfflineMutationEnvelope,
  userId: string,
): unknown {
  return lib.ctx.storage.transactionSync(() => applyMutationInTransaction(lib, mutation, userId));
}

export function applyMutationInTransaction(
  lib: LibraryDurableObject,
  mutation: OfflineMutationEnvelope,
  userId: string,
): unknown {
  const prior = [
    ...lib.sql.exec<ReceiptRow>(
      "SELECT receipt FROM mutation_receipts WHERE mutation_id = ?",
      mutation.mutationId,
    ),
  ][0];
  if (prior) {
    const receipt = JSON.parse(prior.receipt) as Record<string, unknown>;
    return { ...receipt, outcome: "duplicate" };
  }

  const revision = currentRevision(lib);
  if (mutation.baseRevision !== revision) {
    return {
      mutationId: mutation.mutationId,
      outcome: "conflict",
      revision,
      eventId: null,
      errorCode: "revision_conflict",
    };
  }

  const nextRevision = revision + 1;
  const eventId = crypto.randomUUID();
  const occurredAt = new Date().toISOString();
  let normalizedOperation: OfflineMutationEnvelope["operation"] = mutation.operation;
  if (mutation.operation.type === "put") {
    const parsedEntity = EntitySchema.safeParse(mutation.operation.value);
    if (
      !parsedEntity.success ||
      parsedEntity.data.entityType !== mutation.operation.entityType ||
      parsedEntity.data.id !== mutation.operation.entityId ||
      (parsedEntity.data.entityType === "user"
        ? parsedEntity.data.id !== userId
        : parsedEntity.data.userId !== userId)
    ) {
      return {
        mutationId: mutation.mutationId,
        outcome: "rejected",
        revision,
        eventId: null,
        errorCode: "entity_mismatch",
      };
    }
    normalizedOperation = {
      ...mutation.operation,
      value: {
        ...parsedEntity.data,
        revision: nextRevision,
        updatedAt: occurredAt,
      },
    };
  }

  {
    if (normalizedOperation.type === "put") {
      persistEntity(lib, EntitySchema.parse(normalizedOperation.value), nextRevision, Date.now());
    } else if (normalizedOperation.type === "delete") {
      deleteStoredEntity(lib, normalizedOperation.entityType, normalizedOperation.entityId);
      lib.sql.exec(
        `UPDATE entities SET deleted = 1, revision = ?, updated_at = ?
          WHERE entity_type = ? AND entity_id = ?`,
        nextRevision,
        Date.now(),
        normalizedOperation.entityType,
        normalizedOperation.entityId,
      );
      lib.sql.exec(
        "DELETE FROM ordered_relations WHERE owner_type = ? AND owner_id = ?",
        normalizedOperation.entityType,
        normalizedOperation.entityId,
      );
      lib.sql.exec(
        "DELETE FROM ordered_relation_groups WHERE owner_type = ? AND owner_id = ?",
        normalizedOperation.entityType,
        normalizedOperation.entityId,
      );
    } else {
      normalizedOperation = applyReorder(lib, normalizedOperation, nextRevision);
    }

    setLibraryRevision(lib, nextRevision, Date.now());
    lib.sql.exec(
      `INSERT INTO sync_events
        (revision, event_id, mutation_id, operation, occurred_at)
       VALUES (?, ?, ?, ?, ?)`,
      nextRevision,
      eventId,
      mutation.mutationId,
      JSON.stringify(normalizedOperation),
      occurredAt,
    );
    const receipt = {
      mutationId: mutation.mutationId,
      outcome: "applied",
      revision: nextRevision,
      eventId,
      errorCode: null,
    };
    lib.sql.exec(
      "INSERT INTO mutation_receipts(mutation_id, receipt, created_at) VALUES (?, ?, ?)",
      mutation.mutationId,
      JSON.stringify(receipt),
      Date.now(),
    );
  }

  return {
    mutationId: mutation.mutationId,
    outcome: "applied",
    revision: nextRevision,
    eventId,
    errorCode: null,
  };
}

import { PushMutationsRequestSchema } from "@streamist/core/api";
import {
  EntitySchema,
  MutationReceiptSchema,
  OfflineMutationEnvelopeSchema,
  entityKey,
  type Entity,
  type OfflineMutationEnvelope,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import { z } from "zod";

import { SYNC_DELTA_LIMIT, hasCompleteSyncHistory } from "../sync/sync-history.ts";
import { analysisChangesAfter } from "./analysis.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import {
  audioVariantEntity,
  deleteStoredEntity,
  imageVariantEntity,
  persistEntity,
  sourceFileEntity,
} from "./entities.ts";
import { nativeMediaEntities } from "./media.ts";
import { applyReorder } from "./ordering.ts";
import { projectedLibrary, requestedProfile } from "./profiles.ts";
import { publicLibrarySnapshot } from "./public-library.ts";
import deleteOrderedRelationGroupsForOwner from "./queries/sync/delete-ordered-relation-groups-for-owner.sql";
import deleteOrderedRelationsForOwner from "./queries/sync/delete-ordered-relations-for-owner.sql";
import getAudioVariantIncludingDeleted from "./queries/sync/get-audio-variant-including-deleted.sql";
import getEntityIncludingDeleted from "./queries/sync/get-entity-including-deleted.sql";
import getImageVariantIncludingDeleted from "./queries/sync/get-image-variant-including-deleted.sql";
import getMutationReceipt from "./queries/sync/get-mutation-receipt.sql";
import getSourceFileIncludingDeleted from "./queries/sync/get-source-file-including-deleted.sql";
import insertMutationReceipt from "./queries/sync/insert-mutation-receipt.sql";
import insertSyncEvent from "./queries/sync/insert-sync-event.sql";
import listImagesById from "./queries/sync/list-images-by-id.sql";
import listImagesBySourceFile from "./queries/sync/list-images-by-source-file.sql";
import listSyncEventsAfter from "./queries/sync/list-sync-events-after.sql";
import listTracksBySourceFile from "./queries/sync/list-tracks-by-source-file.sql";
import markEntityDeleted from "./queries/sync/mark-entity-deleted.sql";
import pruneAnalysisChanges from "./queries/sync/prune-analysis-changes.sql";
import pruneMutationReceipts from "./queries/sync/prune-mutation-receipts.sql";
import pruneSyncEvents from "./queries/sync/prune-sync-events.sql";
import { fail, ok } from "./result.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";
import type { AudioVariantRow, ImageVariantRow, LibraryCaller, SourceFileRow } from "./types.ts";

const RECEIPT_RETENTION_MILLIS = 30 * 24 * 60 * 60 * 1_000;

/** How many changes an answer lists when the request names no limit that can be used. */
const SYNC_DEFAULT_LIMIT = 250;

/**
 * Drops history nothing reads any more: changes too old for a delta, and receipts of mutations
 * too old to be retried. A later retry is still not applied twice, because its base revision
 * has passed.
 */
export function pruneSyncHistory(lib: LibraryDurableObject, now = Date.now()): void {
  const oldest = currentRevision(lib) - SYNC_DELTA_LIMIT;
  pruneSyncEvents.runSync(lib.sql, {
    oldest,
  });
  pruneAnalysisChanges.runSync(lib.sql, {
    oldest,
  });
  pruneMutationReceipts.runSync(lib.sql, {
    cutoff: now - RECEIPT_RETENTION_MILLIS,
  });
}

/** The query of the changes after a revision; past `limit` of them, the library comes whole. */
export const SyncRequestSchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .transform((limit) => Math.min(limit, SYNC_DELTA_LIMIT))
    .optional()
    .catch(undefined),
});

export type SyncRequest = z.infer<typeof SyncRequestSchema>;

export function pullChanges(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  { after, limit = SYNC_DEFAULT_LIMIT }: SyncRequest,
) {
  const revision = currentRevision(lib);
  const changed = revision > after;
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
  const events = listSyncEventsAfter
    .runSync(lib.sql, {
      after,
      limit: limit + 1,
    })
    .flatMap((event) =>
      event.revision === null
        ? []
        : [
            {
              revision: event.revision,
              operation: event.operation,
            },
          ],
    );
  const snapshot = publicLibrarySnapshot(lib);
  const completeHistory = hasCompleteSyncHistory(events, after, revision);
  let mode: "delta" | "snapshot" = events.length > limit || !completeHistory ? "snapshot" : "delta";
  const changedKeys = new Set<string>();
  const deleted = new Map<
    string,
    {
      entityType: "album" | "artist" | "attachment" | "image" | "playlist" | "tag" | "track";
      id: string;
    }
  >();
  const publicTypes = new Set([
    "album",
    "artist",
    "attachment",
    "image",
    "playlist",
    "tag",
    "track",
  ]);
  const imagesOf = (column: "image_id" | "source_file_id", id: string) => {
    const rows =
      column === "image_id"
        ? (() => {
            const row = listImagesById.runSync(lib.sql, {
              imageId: id,
            });
            return row ? [row] : [];
          })()
        : listImagesBySourceFile.runSync(lib.sql, {
            sourceFileId: id,
          });
    return rows.flatMap((row) =>
      row.id === null
        ? []
        : [
            {
              id: row.id,
              owner_type: row.owner_type,
              owner_id: row.owner_id,
            },
          ],
    );
  };
  const publicByKey = new Map<string, PublicLibraryEntity>(
    snapshot.entities.map((entity) => [entityKey(entity.entityType, entity.id), entity] as const),
  );
  const addPublic = (entityType: string, entityId: string) => {
    if (publicTypes.has(entityType)) {
      changedKeys.add(entityKey(entityType, entityId));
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
        deleted.set(entityKey(operation.entityType, operation.entityId), {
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
        for (const track of listTracksBySourceFile.runSync(lib.sql, {
          sourceFileId: dependency.id,
        })) {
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
    for (const change of analysisChangesAfter(lib, after)) {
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
  const row = getEntityIncludingDeleted.runSync(lib.sql, {
    entityType,
    entityId,
  });
  if (!row || row.entity_type === "image") {
    return null;
  }
  if (row.entity_type === "sourceFile") {
    const source = getSourceFileIncludingDeleted.runSync(lib.sql, {
      sourceFileId: row.entity_id,
    });
    return source ? sourceFileEntity(lib, source as SourceFileRow, row) : null;
  }
  if (row.entity_type === "audioVariant") {
    const variant = getAudioVariantIncludingDeleted.runSync(lib.sql, {
      variantId: row.entity_id,
    });
    return variant ? audioVariantEntity(lib, variant as AudioVariantRow, row) : null;
  }
  if (row.entity_type === "imageVariant") {
    const variant = getImageVariantIncludingDeleted.runSync(lib.sql, {
      variantId: row.entity_id,
    });
    return variant ? imageVariantEntity(lib, variant as ImageVariantRow, row) : null;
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
  const prior = getMutationReceipt.runSync(lib.sql, {
    mutationId: mutation.mutationId,
  });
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
      markEntityDeleted.runSync(lib.sql, {
        revision: nextRevision,
        updatedAt: Date.now(),
        entityType: normalizedOperation.entityType,
        entityId: normalizedOperation.entityId,
      });
      deleteOrderedRelationsForOwner.runSync(lib.sql, {
        ownerType: normalizedOperation.entityType,
        ownerId: normalizedOperation.entityId,
      });
      deleteOrderedRelationGroupsForOwner.runSync(lib.sql, {
        ownerType: normalizedOperation.entityType,
        ownerId: normalizedOperation.entityId,
      });
    } else {
      normalizedOperation = applyReorder(lib, normalizedOperation, nextRevision);
    }

    setLibraryRevision(lib, nextRevision, Date.now());
    insertSyncEvent.runSync(lib.sql, {
      revision: nextRevision,
      eventId,
      mutationId: mutation.mutationId,
      operation: JSON.stringify(normalizedOperation),
      occurredAt,
    });
    const receipt = {
      mutationId: mutation.mutationId,
      outcome: "applied",
      revision: nextRevision,
      eventId,
      errorCode: null,
    };
    insertMutationReceipt.runSync(lib.sql, {
      mutationId: mutation.mutationId,
      receipt: JSON.stringify(receipt),
      createdAt: Date.now(),
    });
  }

  return {
    mutationId: mutation.mutationId,
    outcome: "applied",
    revision: nextRevision,
    eventId,
    errorCode: null,
  };
}

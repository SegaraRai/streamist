import {
  EntitySchema,
  entityKey,
  type Entity,
  type OfflineMutationEnvelope,
} from "@streamist/core/library";
import {
  LibraryCommandEnvelopeSchema,
  LibraryCommandPlanError,
  LibraryCommandReceiptSchema,
  libraryCommandReadScope,
  planLibraryCommand,
  type LibraryCommand,
  type LibraryCommandEnvelope,
  type LibraryCommandReceipt,
  type PlannedEntityWrite,
} from "@streamist/core/management";
import { UserIdSchema } from "@streamist/core/primitives";
import { z } from "zod";

import { artistsLeftUnused } from "./artist-cleanup.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { deleteStoredEntity, entitiesByKeys, entitiesByTypes, persistEntity } from "./entities.ts";
import { applyReorder } from "./ordering.ts";
import { hideRevealedTracks, requestedProfile, visibleAlbumTracks } from "./profiles.ts";
import copyMergedAlbumRules from "./queries/commands/copy-merged-album-rules.sql";
import deleteOrderedRelationGroupsForOwner from "./queries/commands/delete-ordered-relation-groups-for-owner.sql";
import deleteOrderedRelationsForOwner from "./queries/commands/delete-ordered-relations-for-owner.sql";
import enqueueEntityDeletion from "./queries/commands/enqueue-entity-deletion.sql";
import getMutationReceipt from "./queries/commands/get-mutation-receipt.sql";
import hasEntityRow from "./queries/commands/has-entity-row.sql";
import insertMutationReceiptIgnore from "./queries/commands/insert-mutation-receipt-ignore.sql";
import insertMutationReceipt from "./queries/commands/insert-mutation-receipt.sql";
import insertSyncEvent from "./queries/commands/insert-sync-event.sql";
import markEntityDeleted from "./queries/commands/mark-entity-deleted.sql";
import { recordEntityRedirect } from "./redirects.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import { sourceFilesLeftUnused } from "./source-cleanup.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";
import { isTrashedCommand, recordTrash } from "./trash.ts";
import type { LibraryCaller } from "./types.ts";

export function entitiesForCommand(lib: LibraryDurableObject, command: LibraryCommand): Entity[] {
  const { keys, scanTypes } = libraryCommandReadScope(command);
  const found = new Map<string, Entity>();
  for (const entity of [...entitiesByKeys(lib, keys), ...entitiesByTypes(lib, scanTypes)]) {
    found.set(entityKey(entity.entityType, entity.id), entity);
  }
  return [...found.values()];
}

/**
 * Everything that a command writes, and what it read for it: its plan, and the deletes of what it
 * leaves without a use.
 */
export function commandWrites(
  lib: LibraryDurableObject,
  command: LibraryCommand,
  userId: string,
): { entities: Entity[]; writes: PlannedEntityWrite[] } {
  const entities = entitiesForCommand(lib, command);
  const { writes } = planLibraryCommand(
    entities,
    command,
    UserIdSchema.parse(userId),
    new Date().toISOString(),
  );
  return {
    entities,
    writes: [
      ...writes,
      ...sourceFilesLeftUnused(lib, writes),
      ...artistsLeftUnused(lib, writes, {
        trashed: isTrashedCommand(command),
      }),
    ],
  };
}

export function executeLibraryCommand(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  body: unknown,
): LibraryResult<LibraryCommandReceipt> {
  const { userId } = caller;
  const parsed = LibraryCommandEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "Invalid request", z.treeifyError(parsed.error));
  }
  const envelope = parsed.data;
  if (envelope.userId !== userId) {
    return fail(403, "Library owner mismatch");
  }
  // A managed profile only views the library: what it hides must not be changed through it.
  if (requestedProfile(lib, caller).kind !== "owner") {
    return fail(403, "A managed profile cannot change the library");
  }
  const prior = getMutationReceipt.runSync(lib.sql, { mutationId: envelope.commandId });
  if (prior) {
    const receipt = JSON.parse(prior.receipt) as Record<string, unknown>;
    return ok(
      LibraryCommandReceiptSchema.parse({
        ...receipt,
        outcome: "duplicate",
      }),
    );
  }
  const revision = currentRevision(lib);
  if (envelope.baseRevision !== revision) {
    const receipt = {
      commandId: envelope.commandId,
      outcome: "conflict",
      revision,
      eventIds: [],
      errorCode: "revision_conflict",
    };
    return ok(LibraryCommandReceiptSchema.parse(receipt));
  }
  try {
    assertCreatedIdUnused(lib, envelope.command);
    const { writes } = commandWrites(lib, envelope.command, envelope.userId);
    return ok(LibraryCommandReceiptSchema.parse(commitCommandPlan(lib, envelope, writes)));
  } catch (error) {
    const errorCode =
      error instanceof LibraryCommandPlanError ? error.code : "command_execution_failed";
    const receipt = {
      commandId: envelope.commandId,
      outcome: "rejected",
      revision: currentRevision(lib),
      eventIds: [],
      errorCode,
    };
    storeCommandReceipt(lib, envelope.commandId, receipt);
    return ok(LibraryCommandReceiptSchema.parse(receipt));
  }
}

/**
 * The client names what it creates. The plan sees only live entities, so a deleted one's ID would
 * pass it and bring the row back with new contents, leaving its trash entry unable to restore it.
 */
function assertCreatedIdUnused(lib: LibraryDurableObject, command: LibraryCommand): void {
  const created =
    command.type === "artist.create"
      ? { entityType: "artist", entityId: command.artistId }
      : command.type === "album.create"
        ? { entityType: "album", entityId: command.albumId }
        : command.type === "playlist.create"
          ? { entityType: "playlist", entityId: command.playlistId }
          : command.type === "tag.create"
            ? { entityType: "tag", entityId: command.tagId }
            : null;
  if (created && hasEntityRow.runSync(lib.sql, created) !== null) {
    throw new LibraryCommandPlanError("already_exists");
  }
}

export function storeCommandReceipt(
  lib: LibraryDurableObject,
  commandId: string,
  receipt: object,
): void {
  insertMutationReceiptIgnore.runSync(lib.sql, {
    mutationId: commandId,
    receipt: JSON.stringify(receipt),
    createdAt: Date.now(),
  });
}

/**
 * A profile rule on a merged album would go with it, and its tracks would follow the target's
 * rules instead: a hidden album could show its tracks. Each track keeps the source's rule as its
 * own, unless it has one or the target's rule says the same.
 */
function keepMergedAlbumRules(
  lib: LibraryDurableObject,
  sourceAlbumId: string,
  targetAlbumId: string,
): void {
  copyMergedAlbumRules.runSync(lib.sql, {
    updatedAt: Date.now(),
    sourceAlbumId,
    targetAlbumId,
  });
}

export function commitCommandPlan(
  lib: LibraryDurableObject,
  envelope: LibraryCommandEnvelope,
  writes: readonly PlannedEntityWrite[],
): unknown {
  let revision = currentRevision(lib);
  const eventIds: string[] = [];
  const occurredAt = new Date().toISOString();
  // A deletion goes to the trash: its objects stay until the trash purges it.
  const trashed = isTrashedCommand(envelope.command);
  const merge = envelope.command.type === "album.merge" ? envelope.command : null;
  lib.ctx.storage.transactionSync(() => {
    const visibleBefore =
      merge && visibleAlbumTracks(lib, [merge.sourceAlbumId, merge.targetAlbumId]);
    if (isTrashedCommand(envelope.command)) {
      recordTrash(lib, envelope.commandId, envelope.command, writes);
    }
    if (envelope.command.type === "album.merge") {
      keepMergedAlbumRules(lib, envelope.command.sourceAlbumId, envelope.command.targetAlbumId);
      recordEntityRedirect(
        lib,
        "album",
        envelope.command.sourceAlbumId,
        envelope.command.targetAlbumId,
      );
    } else if (envelope.command.type === "artist.merge") {
      recordEntityRedirect(
        lib,
        "artist",
        envelope.command.sourceArtistId,
        envelope.command.targetArtistId,
      );
    }
    for (const write of writes) {
      revision += 1;
      const eventId = crypto.randomUUID();
      eventIds.push(eventId);
      let operation: OfflineMutationEnvelope["operation"];
      if (write.type === "put") {
        operation = {
          type: "put",
          entityType: write.entity.entityType,
          entityId: write.entity.id,
          value: EntitySchema.parse({
            ...write.entity,
            revision,
            updatedAt: occurredAt,
          }),
        };
      } else if (write.type === "delete") {
        operation = {
          type: "delete",
          entityType: write.entityType,
          entityId: write.entityId,
        };
      } else {
        operation = {
          type: "reorder",
          entityType: write.entityType,
          entityId: write.entityId,
          field: write.field,
          itemId: write.itemId,
          ...(write.beforeId === undefined ? {} : { beforeId: write.beforeId }),
          ...(write.afterId === undefined ? {} : { afterId: write.afterId }),
        };
      }
      if (operation.type === "put") {
        persistEntity(lib, EntitySchema.parse(operation.value), revision, Date.now());
      } else if (operation.type === "delete") {
        deleteStoredEntity(lib, operation.entityType, operation.entityId);
        markEntityDeleted.runSync(lib.sql, {
          revision,
          updatedAt: Date.now(),
          entityType: operation.entityType,
          entityId: operation.entityId,
        });
        deleteOrderedRelationsForOwner.runSync(lib.sql, {
          ownerType: operation.entityType,
          ownerId: operation.entityId,
        });
        deleteOrderedRelationGroupsForOwner.runSync(lib.sql, {
          ownerType: operation.entityType,
          ownerId: operation.entityId,
        });
        if (write.type === "delete" && write.objectKey && !trashed) {
          enqueueEntityDeletion.runSync(lib.sql, {
            objectKey: write.objectKey,
            nextAttemptAt: Date.now(),
          });
        }
      } else {
        operation = applyReorder(lib, operation, revision);
      }
      insertSyncEvent.runSync(lib.sql, {
        revision,
        eventId,
        mutationId: envelope.commandId,
        operation: JSON.stringify(operation),
        occurredAt,
      });
    }
    if (merge && visibleBefore) {
      // The rules on the albums and on their tags now meet, but a merge must not show a profile
      // what was hidden from it.
      hideRevealedTracks(lib, merge.targetAlbumId, visibleBefore);
    }
    setLibraryRevision(lib, revision, Date.now());
    const receipt = {
      commandId: envelope.commandId,
      outcome: "applied",
      revision,
      eventIds,
      errorCode: null,
    };
    insertMutationReceipt.runSync(lib.sql, {
      mutationId: envelope.commandId,
      receipt: JSON.stringify(receipt),
      createdAt: Date.now(),
    });
  });
  if (trashed || writes.some((write) => write.type === "delete" && Boolean(write.objectKey))) {
    wakeDeletionConsumer(lib);
  }
  return {
    commandId: envelope.commandId,
    outcome: "applied",
    revision,
    eventIds,
    errorCode: null,
  };
}

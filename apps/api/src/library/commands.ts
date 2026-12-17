import {
  EntitySchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandPlanError,
  libraryCommandReadScope,
  LibraryCommandReceiptSchema,
  planLibraryCommand,
  type Entity,
  type LibraryCommand,
  type LibraryCommandEnvelope,
  type LibraryCommandReceipt,
  type OfflineMutationEnvelope,
  type PlannedEntityWrite,
} from "@streamist/core";
import { z } from "zod";

import { artistsLeftUnused } from "./artist-cleanup.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { deleteStoredEntity, entitiesByKeys, entitiesByTypes, persistEntity } from "./entities.ts";
import { applyReorder } from "./ordering.ts";
import { requestedProfile } from "./profiles.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import { sourceFilesLeftUnused } from "./source-cleanup.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";
import { isTrashedCommand, recordTrash } from "./trash.ts";
import type { LibraryCaller, ReceiptRow } from "./types.ts";

export function entitiesForCommand(lib: LibraryDurableObject, command: LibraryCommand): Entity[] {
  const { keys, scanTypes } = libraryCommandReadScope(command);
  const found = new Map<string, Entity>();
  for (const entity of [...entitiesByKeys(lib, keys), ...entitiesByTypes(lib, scanTypes)]) {
    found.set(`${entity.entityType}:${entity.id}`, entity);
  }
  return [...found.values()];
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
  const prior = [
    ...lib.sql.exec<ReceiptRow>(
      "SELECT receipt FROM mutation_receipts WHERE mutation_id = ?",
      envelope.commandId,
    ),
  ][0];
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
    const plan = planLibraryCommand(
      entitiesForCommand(lib, envelope.command),
      envelope.command,
      envelope.userId,
      new Date().toISOString(),
    );
    return ok(
      LibraryCommandReceiptSchema.parse(
        commitCommandPlan(lib, envelope, [
          ...plan.writes,
          ...sourceFilesLeftUnused(lib, plan.writes),
          ...artistsLeftUnused(lib, plan.writes),
        ]),
      ),
    );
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

export function storeCommandReceipt(
  lib: LibraryDurableObject,
  commandId: string,
  receipt: object,
): void {
  lib.sql.exec(
    `INSERT INTO mutation_receipts(mutation_id, receipt, created_at) VALUES (?, ?, ?)
     ON CONFLICT(mutation_id) DO NOTHING`,
    commandId,
    JSON.stringify(receipt),
    Date.now(),
  );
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
  lib.sql.exec(
    `INSERT OR IGNORE INTO profile_visibility_rules(
       profile_id, subject_type, subject_id, effect, updated_at)
     SELECT rule.profile_id, 'track', track.entity_id, rule.effect, ?
       FROM profile_visibility_rules AS rule
       JOIN entities AS track ON track.entity_type = 'track' AND track.deleted = 0
        AND json_extract(track.payload, '$.albumId') = rule.subject_id
      WHERE rule.subject_type = 'album' AND rule.subject_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM profile_visibility_rules AS target
           WHERE target.profile_id = rule.profile_id AND target.subject_type = 'album'
             AND target.subject_id = ? AND target.effect = rule.effect
        )`,
    Date.now(),
    sourceAlbumId,
    targetAlbumId,
  );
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
  lib.ctx.storage.transactionSync(() => {
    if (isTrashedCommand(envelope.command)) {
      recordTrash(lib, envelope.commandId, envelope.command, writes);
    }
    if (envelope.command.type === "album.merge") {
      keepMergedAlbumRules(lib, envelope.command.sourceAlbumId, envelope.command.targetAlbumId);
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
        lib.sql.exec(
          `UPDATE entities SET deleted = 1, revision = ?, updated_at = ?
            WHERE entity_type = ? AND entity_id = ?`,
          revision,
          Date.now(),
          operation.entityType,
          operation.entityId,
        );
        lib.sql.exec(
          "DELETE FROM ordered_relations WHERE owner_type = ? AND owner_id = ?",
          operation.entityType,
          operation.entityId,
        );
        lib.sql.exec(
          "DELETE FROM ordered_relation_groups WHERE owner_type = ? AND owner_id = ?",
          operation.entityType,
          operation.entityId,
        );
        if (write.type === "delete" && write.objectKey && !trashed) {
          lib.sql.exec(
            `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
             VALUES (?, 'entity_deleted', 0, ?)
             ON CONFLICT(object_key) DO UPDATE SET
               reason = excluded.reason, attempt = 0,
               next_attempt_at = excluded.next_attempt_at,
               lease_owner = NULL, lease_expires_at = NULL,
               last_error = NULL, completed_at = NULL`,
            write.objectKey,
            Date.now(),
          );
        }
      } else {
        operation = applyReorder(lib, operation, revision);
      }
      lib.sql.exec(
        `INSERT INTO sync_events(revision, event_id, mutation_id, operation, occurred_at)
         VALUES (?, ?, ?, ?, ?)`,
        revision,
        eventId,
        envelope.commandId,
        JSON.stringify(operation),
        occurredAt,
      );
    }
    setLibraryRevision(lib, revision, Date.now());
    const receipt = {
      commandId: envelope.commandId,
      outcome: "applied",
      revision,
      eventIds,
      errorCode: null,
    };
    lib.sql.exec(
      "INSERT INTO mutation_receipts(mutation_id, receipt, created_at) VALUES (?, ?, ?)",
      envelope.commandId,
      JSON.stringify(receipt),
      Date.now(),
    );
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

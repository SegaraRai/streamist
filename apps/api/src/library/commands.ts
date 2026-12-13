import {
  EntitySchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandPlanError,
  libraryCommandReadScope,
  planLibraryCommand,
  type Entity,
  type LibraryCommand,
  type LibraryCommandEnvelope,
  type OfflineMutationEnvelope,
  type PlannedEntityWrite,
} from "@streamist/core";

import { jsonError } from "../utils.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { deleteStoredEntity, entitiesByKeys, entitiesByTypes, persistEntity } from "./entities.ts";
import { applyReorder } from "./ordering.ts";
import { currentRevision } from "./store.ts";
import type { ReceiptRow } from "./types.ts";

export function entitiesForCommand(lib: LibraryDurableObject, command: LibraryCommand): Entity[] {
  const { keys, scanTypes } = libraryCommandReadScope(command);
  const found = new Map<string, Entity>();
  for (const entity of [...entitiesByKeys(lib, keys), ...entitiesByTypes(lib, scanTypes)]) {
    found.set(`${entity.entityType}:${entity.id}`, entity);
  }
  return [...found.values()];
}

export async function executeLibraryCommand(
  lib: LibraryDurableObject,
  request: Request,
  url: URL,
): Promise<Response> {
  const userId = url.searchParams.get("userId");
  if (!userId) {
    return jsonError("Missing library owner", 400);
  }
  const parsed = LibraryCommandEnvelopeSchema.safeParse(await request.json());
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const envelope = parsed.data;
  if (envelope.userId !== userId) {
    return jsonError("Library owner mismatch", 403);
  }
  const prior = [
    ...lib.sql.exec<ReceiptRow>(
      "SELECT receipt FROM mutation_receipts WHERE mutation_id = ?",
      envelope.commandId,
    ),
  ][0];
  if (prior) {
    const receipt = JSON.parse(prior.receipt) as Record<string, unknown>;
    return Response.json({ ok: true, data: { ...receipt, outcome: "duplicate" } });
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
    return Response.json({
      ok: true,
      data: receipt,
    });
  }
  try {
    const plan = planLibraryCommand(
      entitiesForCommand(lib, envelope.command),
      envelope.command,
      envelope.userId,
      new Date().toISOString(),
    );
    return Response.json({ ok: true, data: commitCommandPlan(lib, envelope, plan.writes) });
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
    return Response.json({
      ok: true,
      data: receipt,
    });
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

export function commitCommandPlan(
  lib: LibraryDurableObject,
  envelope: LibraryCommandEnvelope,
  writes: readonly PlannedEntityWrite[],
): unknown {
  let revision = currentRevision(lib);
  const eventIds: string[] = [];
  const occurredAt = new Date().toISOString();
  lib.ctx.storage.transactionSync(() => {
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
        if (write.type === "delete" && write.objectKey) {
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
    lib.sql.exec(
      "UPDATE library_state SET revision = ?, updated_at = ? WHERE singleton = 1",
      revision,
      Date.now(),
    );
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
  if (writes.some((write) => write.type === "delete" && Boolean(write.objectKey))) {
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

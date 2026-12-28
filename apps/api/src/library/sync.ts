import { PushMutationsRequestSchema } from "@streamist/core/api";
import {
  EntitySchema,
  MutationReceiptSchema,
  OfflineMutationEnvelopeSchema,
  type OfflineMutationEnvelope,
} from "@streamist/core/library";
import { z } from "zod";

import type { LibraryDurableObject } from "./durable-object.ts";
import { entityWriter, type EntityWrite } from "./entity-writes.ts";
import getMutationReceipt from "./queries/sync/get-mutation-receipt.sql";
import insertMutationReceipt from "./queries/sync/insert-mutation-receipt.sql";
import pruneImportBatches from "./queries/sync/prune-import-batches.sql";
import pruneMutationReceipts from "./queries/sync/prune-mutation-receipts.sql";
import { fail, ok } from "./result.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

const RECEIPT_RETENTION_MILLIS = 30 * 24 * 60 * 60 * 1_000;

/** Prunes receipts that no retry asks for any more: its base revision has long passed. */
export function pruneReceipts(lib: LibraryDurableObject, now = Date.now()): void {
  pruneMutationReceipts.runSync(lib.sql, {
    cutoff: now - RECEIPT_RETENTION_MILLIS,
  });
  pruneImportBatches.runSync(lib.sql, {
    cutoff: now - RECEIPT_RETENTION_MILLIS,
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

  const { operation } = mutation;
  let change: EntityWrite;
  if (operation.type === "put") {
    const parsedEntity = EntitySchema.safeParse(operation.value);
    if (
      !parsedEntity.success ||
      parsedEntity.data.entityType !== operation.entityType ||
      parsedEntity.data.id !== operation.entityId ||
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
    change = {
      type: "put",
      entity: parsedEntity.data,
    };
  } else if (operation.type === "delete") {
    change = {
      ...operation,
      objectKey: null,
    };
  } else {
    change = operation;
  }

  const writer = entityWriter(lib);
  const eventId = writer.write(change);
  const receipt = {
    mutationId: mutation.mutationId,
    outcome: "applied",
    revision: writer.finish(),
    eventId,
    errorCode: null,
  };
  insertMutationReceipt.runSync(lib.sql, {
    mutationId: mutation.mutationId,
    receipt: JSON.stringify(receipt),
    createdAt: Date.now(),
  });
  return receipt;
}

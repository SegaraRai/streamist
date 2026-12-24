import {
  DELETION_BATCH_SIZE,
  DELETION_LEASE_MILLIS,
  deletionFailureTransition,
  nextDeletionAlarm,
} from "../ops/deletion-outbox.ts";
import { cloudAlarm } from "./cloud-jobs.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import clearDeletedSourceFileBlobs from "./queries/deletion/clear-deleted-source-file-blobs.sql";
import countPendingDeletions from "./queries/deletion/count-pending-deletions.sql";
import deleteDeletedAudioVariants from "./queries/deletion/delete-deleted-audio-variants.sql";
import deleteDeletedImageVariants from "./queries/deletion/delete-deleted-image-variants.sql";
import deleteMediaBlob from "./queries/deletion/delete-media-blob.sql";
import isObjectReferenced from "./queries/deletion/is-object-referenced.sql";
import leaseDeletion from "./queries/deletion/lease-deletion.sql";
import listClaimableDeletions from "./queries/deletion/list-claimable-deletions.sql";
import listLeasedDeletions from "./queries/deletion/list-leased-deletions.sql";
import listPendingDeletionSchedules from "./queries/deletion/list-pending-deletion-schedules.sql";
import markDeletionCompleted from "./queries/deletion/mark-deletion-completed.sql";
import markDeletionProtected from "./queries/deletion/mark-deletion-protected.sql";
import recordDeletionFailure from "./queries/deletion/record-deletion-failure.sql";
import { isHeld } from "./restore.ts";
import { ok } from "./result.ts";
import { nextTrashPurge, objectIsInTrash, purgeTrash } from "./trash.ts";

export async function reconcileObjectDeletions(lib: LibraryDurableObject) {
  const data = await processDeletionOutbox(lib);
  return ok(data);
}

export function objectIsReferenced(lib: LibraryDurableObject, objectKey: string): boolean {
  if (objectIsInTrash(lib, objectKey)) {
    return true;
  }
  // CROSS JOIN keeps the blob's lookup first; SQLite would otherwise scan the whole library.
  return Boolean(
    isObjectReferenced.runSync(lib.sql, {
      objectKey,
    }),
  );
}

export function claimDeletionBatch(
  lib: LibraryDurableObject,
  now: number,
  owner: string,
): Array<{
  object_key: string;
  attempt: number;
}> {
  const candidates = listClaimableDeletions.runSync(lib.sql, {
    now,
    limit: DELETION_BATCH_SIZE,
  });
  const leaseExpiresAt = now + DELETION_LEASE_MILLIS;
  lib.ctx.storage.transactionSync(() => {
    for (const row of candidates) {
      if (row.object_key === null) {
        continue;
      }
      leaseDeletion.runSync(lib.sql, {
        leaseOwner: owner,
        leaseExpiresAt,
        objectKey: row.object_key,
        now,
      });
    }
  });
  return listLeasedDeletions
    .runSync(lib.sql, {
      leaseOwner: owner,
      limit: DELETION_BATCH_SIZE,
    })
    .flatMap((row) =>
      row.object_key === null ? [] : [{ object_key: row.object_key, attempt: row.attempt }],
    );
}

export async function scheduleDeletionAlarm(lib: LibraryDurableObject): Promise<void> {
  if (isHeld(lib)) {
    return;
  }
  const now = Date.now();
  const rows = listPendingDeletionSchedules.runSync(lib.sql).map((row) => ({
    nextAttemptAt: row.next_attempt_at,
    leaseExpiresAt: row.lease_expires_at,
  }));
  const purge = nextTrashPurge(lib);
  if (purge !== null) {
    rows.push({
      nextAttemptAt: purge,
      leaseExpiresAt: null,
    });
  }
  const cloud = cloudAlarm(lib);
  if (cloud !== null) {
    rows.push({
      nextAttemptAt: cloud,
      leaseExpiresAt: null,
    });
  }
  const alarm = nextDeletionAlarm(rows, now);
  // On a cold wake the constructor runs before alarm(). Leave a due or earlier
  // alarm alone, even if its work has already finished. Alarms are one-shot.
  if (alarm === null) {
    return;
  }
  const existing = await lib.ctx.storage.getAlarm();
  if (existing === null || alarm < existing) {
    await lib.ctx.storage.setAlarm(alarm);
  }
}

export function wakeDeletionConsumer(lib: LibraryDurableObject): void {
  lib.ctx.waitUntil(scheduleDeletionAlarm(lib));
}

export async function processDeletionOutbox(lib: LibraryDurableObject): Promise<{
  attempted: number;
  deleted: number;
  failed: number;
  protected: number;
  remaining: number;
}> {
  if (isHeld(lib)) {
    const remaining = countPendingDeletions.runSync(lib.sql)?.count ?? 0;
    return {
      attempted: 0,
      deleted: 0,
      failed: 0,
      protected: 0,
      remaining,
    };
  }
  const now = Date.now();
  purgeTrash(lib, {
    dueBy: now,
  });
  const owner = crypto.randomUUID();
  const pending = claimDeletionBatch(lib, now, owner);
  let deleted = 0;
  let failed = 0;
  let protectedCount = 0;
  for (const row of pending) {
    if (objectIsReferenced(lib, row.object_key)) {
      markDeletionProtected.runSync(lib.sql, {
        completedAt: Date.now(),
        objectKey: row.object_key,
        leaseOwner: owner,
      });
      protectedCount += 1;
      continue;
    }
    try {
      await lib.env.MEDIA.delete(row.object_key);
      deleteDeletedAudioVariants.runSync(lib.sql, {
        objectKey: row.object_key,
      });
      deleteDeletedImageVariants.runSync(lib.sql, {
        objectKey: row.object_key,
      });
      clearDeletedSourceFileBlobs.runSync(lib.sql, {
        objectKey: row.object_key,
      });
      deleteMediaBlob.runSync(lib.sql, {
        objectKey: row.object_key,
      });
      markDeletionCompleted.runSync(lib.sql, {
        completedAt: Date.now(),
        objectKey: row.object_key,
        leaseOwner: owner,
      });
      deleted += 1;
    } catch (error) {
      const failure = deletionFailureTransition(row.attempt, Date.now(), Math.random());
      recordDeletionFailure.runSync(lib.sql, {
        attempt: failure.attempt,
        nextAttemptAt: failure.nextAttemptAt,
        lastError: error instanceof Error ? error.message.slice(0, 1_000) : "R2 deletion failed",
        objectKey: row.object_key,
        leaseOwner: owner,
      });
      failed += 1;
    }
  }
  const remaining = countPendingDeletions.runSync(lib.sql)?.count ?? 0;
  await scheduleDeletionAlarm(lib);
  return {
    attempted: pending.length,
    deleted,
    failed,
    protected: protectedCount,
    remaining,
  };
}

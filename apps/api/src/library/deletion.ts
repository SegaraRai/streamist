import {
  DELETION_BATCH_SIZE,
  DELETION_LEASE_MILLIS,
  deletionFailureTransition,
  nextDeletionAlarm,
} from "../ops/deletion-outbox.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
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
    [
      ...lib.sql.exec<{ present: number }>(
        `SELECT 1 AS present
           FROM source_files AS source
           CROSS JOIN entities AS entity ON entity.entity_type = 'sourceFile'
             AND entity.entity_id = source.source_file_id
          WHERE source.blob_object_key = ? AND entity.deleted = 0
         UNION ALL
         SELECT 1 AS present
           FROM audio_variants AS variant
           CROSS JOIN entities AS entity ON entity.entity_type = 'audioVariant'
             AND entity.entity_id = variant.variant_id
          WHERE variant.blob_object_key = ? AND entity.deleted = 0
         UNION ALL
         SELECT 1 AS present
           FROM image_variants AS variant
           CROSS JOIN entities AS entity ON entity.entity_type = 'imageVariant'
             AND entity.entity_id = variant.variant_id
          WHERE variant.blob_object_key = ? AND entity.deleted = 0
         LIMIT 1`,
        objectKey,
        objectKey,
        objectKey,
      ),
    ][0],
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
  const candidates = [
    ...lib.sql.exec<{ object_key: string }>(
      `SELECT object_key
         FROM deletion_outbox
        WHERE completed_at IS NULL
          AND next_attempt_at <= ?
          AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
        ORDER BY next_attempt_at, object_key
        LIMIT ?`,
      now,
      now,
      DELETION_BATCH_SIZE,
    ),
  ];
  const leaseExpiresAt = now + DELETION_LEASE_MILLIS;
  lib.ctx.storage.transactionSync(() => {
    for (const row of candidates) {
      lib.sql.exec(
        `UPDATE deletion_outbox
            SET lease_owner = ?, lease_expires_at = ?
          WHERE object_key = ? AND completed_at IS NULL
            AND next_attempt_at <= ?
            AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        owner,
        leaseExpiresAt,
        row.object_key,
        now,
        now,
      );
    }
  });
  return [
    ...lib.sql.exec<{ object_key: string; attempt: number }>(
      `SELECT object_key, attempt
         FROM deletion_outbox
        WHERE completed_at IS NULL AND lease_owner = ?
        ORDER BY next_attempt_at, object_key
        LIMIT ?`,
      owner,
      DELETION_BATCH_SIZE,
    ),
  ];
}

export async function scheduleDeletionAlarm(lib: LibraryDurableObject): Promise<void> {
  const now = Date.now();
  const rows = [
    ...lib.sql.exec<{
      next_attempt_at: number;
      lease_expires_at: number | null;
    }>(
      `SELECT next_attempt_at, lease_expires_at
         FROM deletion_outbox
        WHERE completed_at IS NULL`,
    ),
  ].map((row) => ({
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
  const alarm = nextDeletionAlarm(rows, now);
  if (alarm === null) {
    await lib.ctx.storage.deleteAlarm();
  } else {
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
      lib.sql.exec(
        `UPDATE deletion_outbox
            SET completed_at = ?, lease_owner = NULL, lease_expires_at = NULL,
                last_error = 'still_referenced'
          WHERE object_key = ? AND lease_owner = ?`,
        Date.now(),
        row.object_key,
        owner,
      );
      protectedCount += 1;
      continue;
    }
    try {
      await lib.env.MEDIA.delete(row.object_key);
      lib.sql.exec(
        `DELETE FROM audio_variants
          WHERE blob_object_key = ? AND EXISTS (
            SELECT 1 FROM entities
             WHERE entity_type = 'audioVariant'
               AND entity_id = audio_variants.variant_id AND deleted = 1
          )`,
        row.object_key,
      );
      lib.sql.exec(
        `DELETE FROM image_variants
          WHERE blob_object_key = ? AND EXISTS (
            SELECT 1 FROM entities
             WHERE entity_type = 'imageVariant'
               AND entity_id = image_variants.variant_id AND deleted = 1
          )`,
        row.object_key,
      );
      lib.sql.exec(
        `UPDATE source_files
            SET blob_object_key = NULL
          WHERE blob_object_key = ? AND EXISTS (
            SELECT 1 FROM entities
             WHERE entity_type = 'sourceFile'
               AND entity_id = source_files.source_file_id AND deleted = 1
          )`,
        row.object_key,
      );
      lib.sql.exec("DELETE FROM media_blobs WHERE object_key = ?", row.object_key);
      lib.sql.exec(
        `UPDATE deletion_outbox
            SET completed_at = ?, lease_owner = NULL, lease_expires_at = NULL,
                last_error = NULL
          WHERE object_key = ? AND lease_owner = ?`,
        Date.now(),
        row.object_key,
        owner,
      );
      deleted += 1;
    } catch (error) {
      const failure = deletionFailureTransition(row.attempt, Date.now(), Math.random());
      lib.sql.exec(
        `UPDATE deletion_outbox
            SET attempt = ?, next_attempt_at = ?, lease_owner = NULL,
                lease_expires_at = NULL, last_error = ?
          WHERE object_key = ? AND lease_owner = ?`,
        failure.attempt,
        failure.nextAttemptAt,
        error instanceof Error ? error.message.slice(0, 1_000) : "R2 deletion failed",
        row.object_key,
        owner,
      );
      failed += 1;
    }
  }
  const remaining =
    [
      ...lib.sql.exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM deletion_outbox WHERE completed_at IS NULL",
      ),
    ][0]?.count ?? 0;
  await scheduleDeletionAlarm(lib);
  return {
    attempted: pending.length,
    deleted,
    failed,
    protected: protectedCount,
    remaining,
  };
}

import {
  BACKUP_RETENTION_DAYS,
  BackupRunSchema,
  BackupStatusSchema,
  type BackupStatus,
} from "@streamist/core/maintenance";
import { BACKUP_PREFIX } from "@streamist/deploy/instance";
import { batch } from "reylo";
import type { z } from "zod";

import finishBackupRun from "../accounts-db/ops/finish-backup-run.sql";
import forgetBackupRuns from "../accounts-db/ops/forget-backup-runs.sql";
import lastSucceededBackup from "../accounts-db/ops/last-succeeded-backup.sql";
import latestBackupRun from "../accounts-db/ops/latest-backup-run.sql";
import listBackupSchema from "../accounts-db/ops/list-backup-schema.sql";
import listBackupUsers from "../accounts-db/ops/list-backup-users.sql";
import startBackupRun from "../accounts-db/ops/start-backup-run.sql";
import startManualBackupRun from "../accounts-db/ops/start-manual-backup-run.sql";
import type { Env } from "../env.ts";
import type { LibraryBackup } from "../library/backup.ts";
import { sha256Hex } from "../utils.ts";
import { diagnosticError } from "./diagnostics.ts";
import { structuredLog } from "./observability.ts";
import { BACKUP_QUIET_MINUTES, BACKUP_TIME_UTC } from "./schedules.config.ts";

const MINUTE_MILLIS = 60 * 1_000;

const DAY_MILLIS = 24 * 60 * MINUTE_MILLIS;

/** A run that has not finished after this long was stopped: each may take 15 minutes. */
const RUN_DEADLINE_MILLIS = 20 * MINUTE_MILLIS;

/**
 * Waits before the libraries that failed are backed up again. A deployment restarts a library, which
 * stops the backup it is sending, and takes about a minute to reach every library.
 */
const RETRY_WAITS_MILLIS = [30 * 1_000, 2 * MINUTE_MILLIS];

/** Backup retention window in milliseconds; matches the R2 lifecycle rule in `setup.ts`. */
export const BACKUP_RETENTION_MILLIS = BACKUP_RETENTION_DAYS * DAY_MILLIS;

export interface BackupObject {
  body: ArrayBuffer;
  sha256: string;
  size: number;
}

interface D1ColumnRow {
  name: string;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function encodeBinary(value: unknown): unknown {
  if (value instanceof ArrayBuffer) {
    return {
      type: "bytes",
      base64: bytesToBase64(new Uint8Array(value)),
    };
  }
  if (ArrayBuffer.isView(value)) {
    return {
      type: "bytes",
      base64: bytesToBase64(
        new Uint8Array(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength),
      ),
    };
  }
  return value;
}

function quoteSqlValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  if (typeof value === "string") {
    return `'${value.replaceAll("'", "''")}'`;
  }
  if (value instanceof ArrayBuffer) {
    return `X'${bytesToHex(new Uint8Array(value))}'`;
  }
  if (ArrayBuffer.isView(value)) {
    return `X'${bytesToHex(
      new Uint8Array(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength),
    )}'`;
  }
  return quoteSqlValue(JSON.stringify(value));
}

function sqlStatement(sql: string): string {
  const trimmed = sql.trim();
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
}

export function encodeBackupRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, encodeBinary(value)]));
}

export async function encodeBackupDocument(document: unknown): Promise<BackupObject> {
  const encoded = new TextEncoder().encode(JSON.stringify(document));
  const body = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  return { body, sha256: await sha256Hex(new Uint8Array(body)), size: body.byteLength };
}

export function backupGeneration(scheduledTime: number): string {
  const timestamp = new Date(scheduledTime).toISOString().replaceAll(":", "-");
  return `${timestamp}-${crypto.randomUUID()}`;
}

export async function exportD1Backup(
  database: D1Database,
  stage: Env["STAGE"],
  createdAt: string,
): Promise<BackupObject> {
  // D1 refuses to read its own `_cf_` tables, and a restored database gets them anew.
  const schema = await listBackupSchema.run(database);
  const tables = schema.filter((entry) => entry.type === "table" && entry.sql);
  const statements = [
    "-- Streamist D1 accounts backup",
    `-- stage: ${stage}`,
    `-- createdAt: ${createdAt}`,
    "PRAGMA foreign_keys=OFF;",
    "BEGIN TRANSACTION;",
  ];
  for (const table of tables) {
    statements.push(sqlStatement(table.sql!));
    const columns = await database
      .prepare(`PRAGMA table_info(${quoteIdentifier(table.name)})`)
      .all<D1ColumnRow>();
    const rows = await database.prepare(`SELECT * FROM ${quoteIdentifier(table.name)}`).all();
    const columnList = columns.results.map((column) => quoteIdentifier(column.name)).join(", ");
    for (const row of rows.results) {
      const values = columns.results.map((column) => quoteSqlValue(row[column.name])).join(", ");
      statements.push(
        `INSERT INTO ${quoteIdentifier(table.name)} (${columnList}) VALUES (${values});`,
      );
    }
  }
  for (const entry of schema.filter((item) => item.type !== "table" && item.sql)) {
    statements.push(sqlStatement(entry.sql!));
  }
  statements.push("COMMIT;", "PRAGMA foreign_keys=ON;", "");
  const encoded = new TextEncoder().encode(statements.join("\n"));
  const body = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  return {
    body,
    sha256: await sha256Hex(new Uint8Array(body)),
    size: body.byteLength,
  };
}

export async function writeBackupObject(
  bucket: R2Bucket,
  key: string,
  backup: BackupObject,
  contentType = "application/json",
): Promise<void> {
  await bucket.put(key, backup.body, {
    httpMetadata: { contentType },
    customMetadata: {
      sha256: backup.sha256,
      size: String(backup.size),
    },
  });
}

/** Streams a library backup directly to R2 without buffering it in memory. */
async function writeLibraryBackup(
  bucket: R2Bucket,
  key: string,
  { body, size, sha256 }: LibraryBackup,
): Promise<void> {
  // R2 requires a known Content-Length when uploading a stream.
  const { readable, writable } = new FixedLengthStream(size);
  await Promise.all([
    body.pipeTo(writable),
    bucket.put(key, readable, {
      // R2 rejects the upload if the received bytes do not match the expected SHA-256.
      sha256,
      httpMetadata: {
        contentType: "application/gzip",
      },
      customMetadata: {
        sha256,
        size: String(size),
      },
    }),
  ]);
}

export async function writeBackupManifest(
  bucket: R2Bucket,
  key: string,
  manifest: unknown,
): Promise<BackupObject> {
  const backup = await encodeBackupDocument(manifest);
  await writeBackupObject(bucket, key, backup);
  return backup;
}

/** Returns the next scheduled backup timestamp (ms) after `now`. */
export function nextBackupAt(now: number): number {
  const today = new Date(now);
  today.setUTCHours(BACKUP_TIME_UTC.hour, BACKUP_TIME_UTC.minute, 0, 0);
  const at = today.getTime();
  return at > now ? at : at + DAY_MILLIS;
}

/** Whether the daily backup is about to start, or may be starting a little late. */
function nearDailyBackup(now: number): boolean {
  const next = nextBackupAt(now);
  return (
    next - now <= BACKUP_QUIET_MINUTES.before * MINUTE_MILLIS ||
    now - (next - DAY_MILLIS) < BACKUP_QUIET_MINUTES.after * MINUTE_MILLIS
  );
}

/** Records the start of the daily backup and runs it. */
export async function runScheduledBackups(env: Env, scheduledTime: number): Promise<void> {
  const generation = backupGeneration(scheduledTime);
  const now = Date.now();
  await batch(env.ACCOUNTS, [
    forgetBackupRuns.bindParams({
      before: now - BACKUP_RETENTION_MILLIS,
    }),
    startBackupRun.bindParams({
      generation,
      startedAt: now,
    }),
  ]);
  await runBackup(env, generation, scheduledTime);
}

/**
 * Starts a backup in the background for the instance owner, unless one is running or the daily one
 * is close: a library drops the backup it is still sending when it makes another.
 */
export async function startManualBackup(
  env: Env,
  now: number,
): Promise<
  | {
      started: true;
    }
  | {
      started: false;
      blockedBy: "running" | "scheduled";
    }
> {
  if (nearDailyBackup(now)) {
    return {
      started: false,
      blockedBy: "scheduled",
    };
  }
  const generation = backupGeneration(now);
  const run = await startManualBackupRun.run(env.ACCOUNTS, {
    generation,
    startedAt: now,
    stoppedBefore: now - RUN_DEADLINE_MILLIS,
  });
  if (!run) {
    return { started: false, blockedBy: "running" };
  }
  try {
    await env.BACKUP_WORKFLOW.create({
      params: {
        generation,
        startedAt: now,
      },
    });
  } catch (error) {
    await finishBackupRun.run(env.ACCOUNTS, {
      finishedAt: Date.now(),
      libraries: 0,
      failures: "[]",
      error: diagnosticError(error).errorMessage,
      generation,
    });
    throw error;
  }
  return { started: true };
}

/**
 * Backs up the accounts D1 database and every user library, recording the outcome of the run that
 * `generation` names in D1.
 */
export async function runBackup(
  env: Env,
  generation: string,
  scheduledTime: number,
): Promise<void> {
  const outcome = {
    libraries: 0,
    failures: [] as string[],
  };
  let stopped: string | null = null;
  try {
    await backUpEverything(env, scheduledTime, generation, outcome);
  } catch (error) {
    stopped = diagnosticError(error).errorMessage;
    throw error;
  } finally {
    await finishBackupRun.run(env.ACCOUNTS, {
      finishedAt: Date.now(),
      libraries: outcome.libraries,
      failures: JSON.stringify(outcome.failures),
      error: stopped,
      generation,
    });
  }
  if (outcome.failures.length > 0) {
    throw new Error(`Library backups failed: ${outcome.failures.join("; ")}`);
  }
}

async function backUpEverything(
  env: Env,
  scheduledTime: number,
  generation: string,
  outcome: {
    libraries: number;
    failures: string[];
  },
): Promise<void> {
  const createdAt = new Date(scheduledTime).toISOString();
  const root = `${BACKUP_PREFIX}${env.STAGE}`;
  const d1Key = `${root}/global/d1/accounts/${generation}.sql`;
  const d1Backup = await exportD1Backup(env.ACCOUNTS, env.STAGE, createdAt);
  await writeBackupObject(env.BACKUPS, d1Key, d1Backup, "application/sql");
  const objects: Array<{
    scope: "global" | "user";
    userId?: string;
    key: string;
    sha256: string;
    size: number;
  }> = [
    {
      scope: "global",
      key: d1Key,
      sha256: d1Backup.sha256,
      size: d1Backup.size,
    },
  ];
  const backUpLibrary = async (userId: string, libraryName: string) => {
    const backup = await env.LIBRARIES.getByName(libraryName).backup();
    const key = `${root}/users/${userId}/library/${generation}.json.gz`;
    await writeLibraryBackup(env.BACKUPS, key, backup);
    const object = {
      key,
      sha256: backup.sha256,
      size: backup.size,
    };
    await writeBackupManifest(env.BACKUPS, `${root}/users/${userId}/manifests/${generation}.json`, {
      kind: "streamist.user-backup-manifest",
      schemaVersion: 1,
      stage: env.STAGE,
      userId,
      createdAt,
      generation,
      objects: [object],
    });
    objects.push({
      scope: "user",
      userId,
      ...object,
    });
    outcome.libraries += 1;
  };
  let pending = await listBackupUsers.run(env.ACCOUNTS);
  for (let attempt = 0; pending.length > 0; attempt += 1) {
    const failed: typeof pending = [];
    outcome.failures = [];
    for (const user of pending) {
      try {
        await backUpLibrary(user.id, user.durable_object_name);
      } catch (error) {
        // The other libraries are still backed up.
        const diagnostic = diagnosticError(error);
        console.warn(
          structuredLog("warn", "backup.library_failed", {
            userId: user.id,
            attempt,
            ...diagnostic,
          }),
        );
        failed.push(user);
        outcome.failures.push(`@${user.username}: ${diagnostic.errorMessage}`);
      }
    }
    const wait = RETRY_WAITS_MILLIS[attempt];
    if (failed.length === 0 || wait === undefined) {
      break;
    }
    await scheduler.wait(wait);
    pending = failed;
  }
  await writeBackupManifest(env.BACKUPS, `${root}/global/manifests/${generation}.json`, {
    kind: "streamist.backup-manifest",
    schemaVersion: 1,
    stage: env.STAGE,
    createdAt,
    generation,
    objects,
    failures: outcome.failures,
  });
}

interface BackupRunRow {
  started_at: number;
  finished_at: number | null;
  libraries: number;
  failures: string;
  error: string | null;
}

export function backupRunSummary(row: BackupRunRow, now: number): z.infer<typeof BackupRunSchema> {
  const failures = JSON.parse(row.failures) as string[];
  return BackupRunSchema.parse({
    startedAt: new Date(row.started_at).toISOString(),
    finishedAt: row.finished_at === null ? null : new Date(row.finished_at).toISOString(),
    outcome:
      row.finished_at === null
        ? now - row.started_at >= RUN_DEADLINE_MILLIS
          ? "interrupted"
          : "running"
        : row.error !== null
          ? "failed"
          : failures.length > 0
            ? "partial"
            : "succeeded",
    libraries: row.libraries,
    failures,
    error: row.error,
  });
}

/** Returns the backup status summary shown to the instance owner. */
export async function backupStatus(database: D1Database, now: number): Promise<BackupStatus> {
  const [row, succeeded] = await batch(database, [
    latestBackupRun.bindParams(),
    lastSucceededBackup.bindParams(),
  ]);
  const finishedAt = succeeded?.finished_at;
  const latest = row ? backupRunSummary(row, now) : null;
  return BackupStatusSchema.parse({
    latest,
    lastSucceededAt: finishedAt ? new Date(finishedAt).toISOString() : null,
    nextRunAt: new Date(nextBackupAt(now)).toISOString(),
    blockedBy:
      latest?.outcome === "running" ? "running" : nearDailyBackup(now) ? "scheduled" : null,
  });
}

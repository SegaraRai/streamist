import { BackupRunSchema, BackupStatusSchema, type BackupStatus } from "@streamist/core";
import type { z } from "zod";

import type { Env } from "../env.ts";
import { diagnosticError } from "./diagnostics.ts";

export interface BackupObject {
  body: ArrayBuffer;
  sha256: string;
  size: number;
}

interface D1SchemaRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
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
    return { type: "bytes", base64: bytesToBase64(new Uint8Array(value)) };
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

async function sha256Hex(body: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", body);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function encodeBackupDocument(document: unknown): Promise<BackupObject> {
  const encoded = new TextEncoder().encode(JSON.stringify(document));
  const body = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  return { body, sha256: await sha256Hex(body), size: body.byteLength };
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
  const schema = await database
    .prepare(
      `SELECT type, name, tbl_name, sql
         FROM sqlite_schema
        WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
        ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name`,
    )
    .all<D1SchemaRow>();
  const tables = schema.results.filter((entry) => entry.type === "table" && entry.sql);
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
  for (const entry of schema.results.filter((item) => item.type !== "table" && item.sql)) {
    statements.push(sqlStatement(entry.sql!));
  }
  statements.push("COMMIT;", "PRAGMA foreign_keys=ON;", "");
  const encoded = new TextEncoder().encode(statements.join("\n"));
  const body = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  return { body, sha256: await sha256Hex(body), size: body.byteLength };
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

export async function writeBackupManifest(
  bucket: R2Bucket,
  key: string,
  manifest: unknown,
): Promise<BackupObject> {
  const backup = await encodeBackupDocument(manifest);
  await writeBackupObject(bucket, key, backup);
  return backup;
}

/** Records that a backup started. Binds the generation and the time. */
export const startBackupRun = `INSERT INTO backup_runs(generation, started_at) VALUES (?, ?)`;

/**
 * Records how a backup ended. Binds the time, the libraries written, the failures as a JSON
 * array, the error that stopped it or null, and the generation.
 */
export const finishBackupRun = `UPDATE backup_runs
   SET finished_at = ?, libraries = ?, failures = ?, error = ?
 WHERE generation = ?`;

/** Forgets runs older than the backups themselves. Binds the oldest time to keep. */
export const forgetBackupRuns = `DELETE FROM backup_runs WHERE started_at < ?`;

/** How long the bucket keeps a backup; the lifecycle rule that `setup.ts` sets agrees. */
export const BACKUP_RETENTION_MILLIS = 90 * 24 * 60 * 60 * 1_000;

/** When the backup runs: every day at 03:15 UTC. `cloudflare.config.ts` schedules it. */
export const BACKUP_SCHEDULE = "15 3 * * *";

/** The next time the backup runs after `now`. */
export function nextBackupAt(now: number): number {
  const today = new Date(now);
  today.setUTCHours(3, 15, 0, 0);
  const at = today.getTime();
  return at > now ? at : at + 24 * 60 * 60 * 1_000;
}

/** Backs up the accounts database and every library, and records how it went. */
export async function runScheduledBackups(env: Env, scheduledTime: number): Promise<void> {
  const generation = backupGeneration(scheduledTime);
  const now = Date.now();
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare(forgetBackupRuns).bind(now - BACKUP_RETENTION_MILLIS),
    env.ACCOUNTS.prepare(startBackupRun).bind(generation, now),
  ]);
  const outcome = { libraries: 0, failures: [] as string[] };
  let stopped: string | null = null;
  try {
    await backUpEverything(env, scheduledTime, generation, outcome);
  } catch (error) {
    stopped = diagnosticError(error).errorMessage;
    throw error;
  } finally {
    await env.ACCOUNTS.prepare(finishBackupRun)
      .bind(Date.now(), outcome.libraries, JSON.stringify(outcome.failures), stopped, generation)
      .run();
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
  const root = `backups/${env.STAGE}`;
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
  const users = await env.ACCOUNTS.prepare(
    "SELECT id, username, durable_object_name FROM users ORDER BY id",
  ).all<{ id: string; username: string; durable_object_name: string }>();
  const failures = outcome.failures;
  for (const user of users.results) {
    try {
      const response = await env.LIBRARIES.getByName(user.durable_object_name).backup();
      const body = await response.arrayBuffer();
      const backup: BackupObject = { body, sha256: await sha256Hex(body), size: body.byteLength };
      const key = `${root}/users/${user.id}/library/${generation}.json.gz`;
      await writeBackupObject(env.BACKUPS, key, backup, "application/gzip");
      objects.push({
        scope: "user",
        userId: user.id,
        key,
        sha256: backup.sha256,
        size: backup.size,
      });
      await writeBackupManifest(
        env.BACKUPS,
        `${root}/users/${user.id}/manifests/${generation}.json`,
        {
          kind: "streamist.user-backup-manifest",
          schemaVersion: 1,
          stage: env.STAGE,
          userId: user.id,
          createdAt,
          generation,
          objects: [
            {
              key,
              sha256: backup.sha256,
              size: backup.size,
            },
          ],
        },
      );
      outcome.libraries += 1;
    } catch (error) {
      // The other libraries are still backed up.
      failures.push(`@${user.username}: ${diagnosticError(error).errorMessage}`);
    }
  }
  await writeBackupManifest(env.BACKUPS, `${root}/global/manifests/${generation}.json`, {
    kind: "streamist.backup-manifest",
    schemaVersion: 1,
    stage: env.STAGE,
    createdAt,
    generation,
    objects,
    failures,
  });
}

/** The latest run. Binds nothing. */
export const latestBackupRun = `SELECT generation, started_at, finished_at, libraries, failures, error
  FROM backup_runs ORDER BY started_at DESC LIMIT 1`;

/** When the last run that wrote everything finished. Binds nothing. */
export const lastSucceededBackup = `SELECT MAX(finished_at) AS finished_at FROM backup_runs
 WHERE finished_at IS NOT NULL AND error IS NULL AND failures = '[]'`;

/** A run that has not finished after this long was stopped; a scheduled Worker runs 15 minutes. */
const RUN_DEADLINE_MILLIS = 60 * 60 * 1_000;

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
        ? now - row.started_at > RUN_DEADLINE_MILLIS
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

/** What the instance owner sees of the daily backups. */
export async function backupStatus(database: D1Database, now: number): Promise<BackupStatus> {
  const [latest, succeeded] = await database.batch<BackupRunRow | { finished_at: number | null }>([
    database.prepare(latestBackupRun),
    database.prepare(lastSucceededBackup),
  ]);
  const row = latest?.results[0] as BackupRunRow | undefined;
  const finishedAt = (succeeded?.results[0] as { finished_at: number | null } | undefined)
    ?.finished_at;
  return BackupStatusSchema.parse({
    latest: row ? backupRunSummary(row, now) : null,
    lastSucceededAt: finishedAt ? new Date(finishedAt).toISOString() : null,
    nextRunAt: new Date(nextBackupAt(now)).toISOString(),
  });
}

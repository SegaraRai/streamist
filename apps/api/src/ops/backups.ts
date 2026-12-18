import type { Env } from "../env.ts";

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

export async function runScheduledBackups(env: Env, scheduledTime: number): Promise<void> {
  const createdAt = new Date(scheduledTime).toISOString();
  const generation = backupGeneration(scheduledTime);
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
  }> = [{ scope: "global", key: d1Key, sha256: d1Backup.sha256, size: d1Backup.size }];

  const users = await env.ACCOUNTS.prepare(
    "SELECT id, durable_object_name FROM users ORDER BY id",
  ).all<{ id: string; durable_object_name: string }>();
  const failures: string[] = [];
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
          objects: [{ key, sha256: backup.sha256, size: backup.size }],
        },
      );
    } catch (error) {
      // The other libraries are still backed up.
      failures.push(`${user.id}: ${String(error)}`);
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
  if (failures.length > 0) {
    throw new Error(`Library backups failed: ${failures.join("; ")}`);
  }
}

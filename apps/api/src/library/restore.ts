import type { SqlStorageValue } from "@cloudflare/workers-types";

import { readLibraryBackup, type BackupHead } from "./backup-reader.ts";
import { scheduleDeletionAlarm } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { LATEST_VERSION, migrate } from "./migrate.ts";
import listBackupSchema from "./queries/maintenance/list-backup-schema.sql";
import { INCONSISTENCIES } from "./relational-schema.ts";
import { fail, ok } from "./result.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";

/**
 * Library restore never mutates the active Durable Object: backups are loaded into a new Durable
 * Object and then activated by switching the account's pointer, leaving the previous library intact
 * for rollback.
 */

/** KV key stored outside SQL tables so backups do not copy restore metadata into other libraries. */
const STATE_KEY = "restore";

/**
 * Revision increment applied on activation so clients and caches never collide with revisions
 * previously served by the old library (including when the old library is unreachable).
 */
const REVISION_JUMP = 1_000_000;

const STAGED = "restore:";

export interface RestoreState {
  /**
   * When true, pauses background work (object deletion and cloud dispatch) so an inactive library
   * cannot delete R2 media still referenced by the active library or start transcoding.
   */
  held: boolean;
  /** Source backup metadata for a restored library, or null for an account's original library. */
  backup: { key: string; createdAt: string; revision: number } | null;
  /** False while a backup load is in progress or was interrupted before completion. */
  ready: boolean;
}

export function restoreState(lib: LibraryDurableObject): RestoreState | null {
  return lib.ctx.storage.kv.get<RestoreState>(STATE_KEY) ?? null;
}

export function isHeld(lib: LibraryDurableObject): boolean {
  return restoreState(lib)?.held === true;
}

function setHeld(lib: LibraryDurableObject, held: boolean): void {
  const state = restoreState(lib) ?? {
    backup: null,
    ready: true,
  };
  lib.ctx.storage.kv.put(STATE_KEY, {
    ...state,
    held,
  } satisfies RestoreState);
}

/** Pauses background work on this library and returns its current revision. */
export function holdLibrary(lib: LibraryDurableObject): number {
  setHeld(lib, true);
  return currentRevision(lib);
}

/** Resumes background work and reschedules the deletion alarm. */
export async function releaseLibrary(lib: LibraryDurableObject): Promise<void> {
  setHeld(lib, false);
  await scheduleDeletionAlarm(lib);
}

/** Advances the library revision past `seen` by `REVISION_JUMP` and invalidates snapshot caches. */
export function raiseRevision(lib: LibraryDurableObject, seen: number): number {
  const revision = Math.max(currentRevision(lib), seen) + REVISION_JUMP;
  setLibraryRevision(lib, revision);
  lib.publicSnapshotCache = null;
  lib.deliveredSnapshotCache = null;
  return revision;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Loads a backup into this library, which must be new. */
export async function loadLibraryBackup(lib: LibraryDurableObject, key: string) {
  if (restoreState(lib) || currentRevision(lib) > 0) {
    return fail(409, "This library exists already: choose another name, or delete it first");
  }
  const object = await lib.env.BACKUPS.get(key);
  if (!object) {
    return fail(404, "Backup not found");
  }
  lib.ctx.storage.kv.put(STATE_KEY, {
    held: true,
    backup: null,
    ready: false,
  } satisfies RestoreState);
  try {
    const { head, rows } = await stageBackup(lib, object.body);
    lib.ctx.storage.transactionSync(() => {
      replaceTables(lib, head, rows);
    });
    lib.ctx.storage.kv.put(STATE_KEY, {
      held: true,
      backup: { key, createdAt: head.createdAt, revision: head.revision },
      ready: true,
    } satisfies RestoreState);
    return ok({
      createdAt: head.createdAt,
      revision: currentRevision(lib),
      rows: Object.fromEntries([...rows].map(([table, { count }]) => [table, count])),
    });
  } catch (error) {
    // Nothing uses the library yet, so a failed load leaves nothing behind.
    await emptyLibrary(lib);
    return fail(422, `The backup was not restored: ${String(error)}`);
  }
}

/** Clears all storage and alarms, then reinitializes an empty schema (in case the DO stays in memory). */
export async function emptyLibrary(lib: LibraryDurableObject): Promise<void> {
  await lib.ctx.storage.deleteAlarm();
  await lib.ctx.storage.deleteAll();
  migrate(lib);
}

type StagedRows = Map<string, { columns: string[]; count: number }>;

/**
 * Streams backup rows into unconstrained staging tables because rows arrive across async turns
 * and not in foreign-key dependency order.
 */
async function stageBackup(lib: LibraryDurableObject, body: ReadableStream<Uint8Array>) {
  let head: BackupHead | undefined;
  const rows: StagedRows = new Map();
  const inserts = new Map<string, string>();
  await readLibraryBackup(body, {
    head(value) {
      head = value;
    },
    row(table, row) {
      let staged = rows.get(table);
      if (!staged) {
        const columns = Object.keys(row);
        const list = columns.map(quote).join(", ");
        lib.sql.exec(`CREATE TABLE ${quote(STAGED + table)} (${list})`);
        inserts.set(
          table,
          `INSERT INTO ${quote(STAGED + table)} (${list}) VALUES (${columns.map(() => "?").join(", ")})`,
        );
        staged = { columns, count: 0 };
        rows.set(table, staged);
      }
      const values = staged.columns.map((column): SqlStorageValue => row[column] ?? null);
      lib.sql.exec(inserts.get(table)!, ...values);
      staged.count += 1;
    },
  });
  if (!head) {
    throw new Error("The backup is empty");
  }
  return { head, rows };
}

/** Replaces this library's tables with the staged backup tables and runs any pending migrations. */
function replaceTables(lib: LibraryDurableObject, head: BackupHead, rows: StagedRows): void {
  const { sql } = lib;
  const create = (type: string) => {
    for (const entry of head.schema) {
      if (entry.type === type && entry.sql) {
        sql.exec(entry.sql);
      }
    }
  };
  sql.exec("PRAGMA defer_foreign_keys = ON");
  const replaced = listBackupSchema.runSync(sql);
  // Dropping a table deletes the rows that refer to it, whose triggers may need one dropped before.
  for (const { type, name } of replaced) {
    if (type === "trigger" && name) {
      sql.exec(`DROP TRIGGER ${quote(name)}`);
    }
  }
  for (const { type, name } of replaced) {
    if (type === "table" && name && !name.startsWith(STAGED)) {
      sql.exec(`DROP TABLE ${quote(name)}`);
    }
  }
  create("table");
  // Create temporary indexes on foreign-key columns so deferred FK checks avoid full table scans.
  const indexes: string[] = [];
  for (const table of rows.keys()) {
    const keys = new Map<number, string[]>();
    for (const { id, from } of sql.exec<{ id: number; from: string }>(
      `PRAGMA foreign_key_list(${quote(table)})`,
    )) {
      keys.set(id, [...(keys.get(id) ?? []), from]);
    }
    for (const columns of keys.values()) {
      const index = quote(`${STAGED}index:${String(indexes.length)}`);
      sql.exec(`CREATE INDEX ${index} ON ${quote(table)} (${columns.map(quote).join(", ")})`);
      indexes.push(index);
    }
  }
  for (const [table, { columns }] of rows) {
    const list = columns.map(quote).join(", ");
    sql.exec(`INSERT INTO ${quote(table)} (${list}) SELECT ${list} FROM ${quote(STAGED + table)}`);
  }
  // Check foreign keys explicitly inside the transaction; DOs otherwise abort silently on commit.
  const [broken] = sql.exec<{ table: string }>("PRAGMA foreign_key_check").toArray();
  if (broken) {
    throw new Error(`a row of ${broken.table} refers to one that is missing`);
  }
  for (const index of indexes) {
    sql.exec(`DROP INDEX ${index}`);
  }
  for (const table of rows.keys()) {
    sql.exec(`DROP TABLE ${quote(STAGED + table)}`);
  }
  // Create indexes, triggers, and views last since the backup already contains trigger-derived rows.
  create("index");
  create("trigger");
  create("view");
  const [latest] = sql
    .exec<{ version: number | null }>("SELECT MAX(version) AS version FROM schema_migrations")
    .toArray();
  if ((latest?.version ?? 0) > LATEST_VERSION) {
    throw new Error("it comes from a newer release of Streamist: update the instance first");
  }
  migrate(lib);
  // Verify trigger invariants retroactively since triggers were created after row insertion.
  for (const query of INCONSISTENCIES) {
    const [found] = sql.exec<{ id: string }>(query).toArray();
    if (found) {
      throw new Error(`its tables do not agree on ${found.id}`);
    }
  }
}

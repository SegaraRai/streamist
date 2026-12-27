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
 * Restoring a library never touches the one in use: a backup is loaded into a new Durable Object,
 * and the account is then pointed at it. The library it had stays as it was, to go back to.
 */

/** Kept beside the SQL tables, so that no backup carries it into another library. */
const STATE_KEY = "restore";

/**
 * How far a library jumps ahead when it takes over. Devices and caches know a library by its
 * revision, so one that was already used must never name other contents. The jump also covers a
 * library in use that can no longer be asked for its revision.
 */
const REVISION_JUMP = 1_000_000;

const STAGED = "restore:";

export interface RestoreState {
  /**
   * Whether the library's background work waits: a library that is not in use must not delete
   * objects that the one in use still needs, nor start transcoding.
   */
  held: boolean;
  /** The backup the library was loaded from; null for the library an account had before. */
  backup: { key: string; createdAt: string; revision: number } | null;
  /** Whether the library is complete; a load that was interrupted leaves it false. */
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

/** Stops the library's background work, and answers with its revision. */
export function holdLibrary(lib: LibraryDurableObject): number {
  setHeld(lib, true);
  return currentRevision(lib);
}

/** Lets the library's background work go on. */
export async function releaseLibrary(lib: LibraryDurableObject): Promise<void> {
  setHeld(lib, false);
  await scheduleDeletionAlarm(lib);
}

/** Moves the library past every revision that the account's devices may have seen. */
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

/** Deletes everything, and leaves the library as new, since the object may stay in memory. */
export async function emptyLibrary(lib: LibraryDurableObject): Promise<void> {
  await lib.ctx.storage.deleteAlarm();
  await lib.ctx.storage.deleteAll();
  migrate(lib);
}

type StagedRows = Map<string, { columns: string[]; count: number }>;

/**
 * Copies the rows into tables without constraints: they arrive over many turns, in no order that
 * the foreign keys would allow.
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

/** Puts the backup's own tables in place of the new library's, and brings them up to date. */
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
  for (const { type, name } of listBackupSchema.runSync(sql)) {
    if (type === "table" && name && !name.startsWith(STAGED)) {
      sql.exec(`DROP TABLE ${quote(name)}`);
    }
  }
  create("table");
  // While keys are unresolved, SQLite looks for the children of every row it inserts. Without an
  // index on each key that reads the whole table each time, too slow for a large library.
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
  // A Durable Object finds a broken key only after the transaction, and then resets without
  // telling the caller, so look for one here.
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
  // Triggers come last: the backup already holds what they would record.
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
  // The triggers that keep the tables consistent came after the rows.
  for (const query of INCONSISTENCIES) {
    const [found] = sql.exec<{ id: string }>(query).toArray();
    if (found) {
      throw new Error(`its tables do not agree on ${found.id}`);
    }
  }
}

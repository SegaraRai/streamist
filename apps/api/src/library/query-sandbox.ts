import {
  LIBRARY_QUERY_MAX_ROWS,
  LIBRARY_SQL_OWNED,
  LIBRARY_SQL_VERSION,
  libraryQueryError,
  libraryQueryIdColumns,
  librarySqlColumns,
  librarySqlFingerprint,
  librarySqlRows,
  librarySqlSchema,
  type LibraryQueryResult,
  type LibrarySqlTableName,
  type PublicLibraryEntity,
} from "@streamist/core";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { SYNC_DELTA_LIMIT } from "../sync/sync-history.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import type { LibraryCaller } from "./types.ts";

/** How much of a query's answer is sent at most, besides its row limit. */
const MAX_ANSWER_CHARACTERS = 512 * 1024;

const ROLLBACK = Symbol("rollback");

type SqlValue = string | number | null;

interface LibraryChanges {
  mode: "delta" | "snapshot";
  entities: PublicLibraryEntity[];
  deleted: {
    entityType: string;
    id: string;
  }[];
  revision: number;
}

/**
 * A copy of one profile's view of a library as SQL tables, where agents run read-only queries.
 * It holds only what that profile's snapshot holds, never the library's own tables, so a query
 * cannot reach hidden music, jobs or storage keys; and a heavy query stalls only this object, not
 * playback or sync. It catches up with the library when a query comes, writing only the records
 * that changed.
 */
export class LibraryQuerySandbox extends DurableObject<Env> {
  readonly #sql: SqlStorage;
  #catchingUp: Promise<LibraryResult<number>> | null = null;

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.#sql = state.storage.sql;
    void state.blockConcurrencyWhile(async () => {
      this.#prepare();
    });
  }

  /** Runs one SELECT or WITH statement over the tables, as up to date as the library is. */
  async query(request: {
    library: string;
    caller: LibraryCaller;
    sql: string;
  }): Promise<LibraryResult<LibraryQueryResult>> {
    const invalid = libraryQueryError(request.sql);
    if (invalid) {
      return {
        ...fail(400, invalid),
        code: "invalid_query",
      };
    }
    this.#catchingUp ??= this.#catchUp(request.library, request.caller).finally(() => {
      this.#catchingUp = null;
    });
    const caughtUp = await this.#catchingUp;
    if (!caughtUp.ok) {
      return caughtUp;
    }
    try {
      return ok({
        revision: caughtUp.data,
        ...this.#run(request.sql),
      });
    } catch (error) {
      // The query's own mistake, such as an unknown column; SQLite names it.
      const message = error instanceof Error ? error.message.replace(/: SQLITE_\w+$/u, "") : "";
      return {
        ...fail(400, message || "The query failed."),
        code: "invalid_query",
      };
    }
  }

  /** Creates the tables, or builds them again when they are of another version. */
  #prepare(): void {
    const state = this.#sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sandbox_state'",
      )
      .toArray();
    if (state.length) {
      const version = this.#sql
        .exec<{ version: number }>("SELECT version FROM sandbox_state")
        .toArray()[0]?.version;
      if (version === LIBRARY_SQL_VERSION) {
        return;
      }
    }
    this.ctx.storage.transactionSync(() => {
      for (const { name, type } of this.#sql
        .exec<{ name: string; type: string }>(
          "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
        )
        .toArray()) {
        this.#sql.exec(`DROP ${type === "view" ? "VIEW" : "TABLE"} IF EXISTS "${name}"`);
      }
      this.#sql.exec(
        "CREATE TABLE sandbox_state (version INTEGER NOT NULL, revision INTEGER NOT NULL)",
      );
      this.#sql.exec(
        "INSERT INTO sandbox_state (version, revision) VALUES (?, 0)",
        LIBRARY_SQL_VERSION,
      );
      this.#sql.exec(
        "CREATE TABLE sandbox_fingerprints (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) WITHOUT ROWID",
      );
      for (const statement of librarySqlSchema()) {
        this.#sql.exec(statement);
      }
    });
  }

  #revision(): number {
    return (
      this.#sql.exec<{ revision: number }>("SELECT revision FROM sandbox_state").toArray()[0]
        ?.revision ?? 0
    );
  }

  /** Applies what changed in the library since this copy's revision. */
  async #catchUp(library: string, caller: LibraryCaller): Promise<LibraryResult<number>> {
    const after = this.#revision();
    const result = await this.env.LIBRARIES.getByName(library).sync(caller, {
      after: String(after),
      limit: String(SYNC_DELTA_LIMIT),
    });
    if (!result.ok) {
      return result;
    }
    const changes = result.data as LibraryChanges;
    if (changes.revision === after) {
      return ok(after);
    }
    this.ctx.storage.transactionSync(() => {
      const incoming = new Set<string>();
      for (const entity of changes.entities) {
        const owned = LIBRARY_SQL_OWNED[entity.entityType];
        if (!owned) {
          continue;
        }
        const key = `${entity.entityType}:${entity.id}`;
        incoming.add(key);
        const rows = librarySqlRows(entity);
        const fingerprint = librarySqlFingerprint(rows);
        const stored = this.#sql
          .exec<{
            fingerprint: string;
          }>("SELECT fingerprint FROM sandbox_fingerprints WHERE key = ?", key)
          .toArray()[0]?.fingerprint;
        if (stored === fingerprint) {
          continue;
        }
        this.#remove(entity.entityType, entity.id);
        for (const [table, tableRows] of Object.entries(rows)) {
          this.#insert(table as LibrarySqlTableName, tableRows);
        }
        this.#sql.exec(
          "INSERT OR REPLACE INTO sandbox_fingerprints (key, fingerprint) VALUES (?, ?)",
          key,
          fingerprint,
        );
      }
      const gone =
        changes.mode === "snapshot"
          ? this.#sql
              .exec<{ key: string }>("SELECT key FROM sandbox_fingerprints")
              .toArray()
              .map(({ key }) => key)
              .filter((key) => !incoming.has(key))
          : changes.deleted.map(({ entityType, id }) => `${entityType}:${id}`);
      for (const key of gone) {
        const separator = key.indexOf(":");
        this.#remove(key.slice(0, separator), key.slice(separator + 1));
      }
      this.#sql.exec("UPDATE sandbox_state SET revision = ?", changes.revision);
    });
    return ok(changes.revision);
  }

  #remove(entityType: string, id: string): void {
    for (const { table, key } of LIBRARY_SQL_OWNED[
      entityType as PublicLibraryEntity["entityType"]
    ] ?? []) {
      this.#sql.exec(`DELETE FROM ${table} WHERE ${key} = ?`, id);
    }
    this.#sql.exec("DELETE FROM sandbox_fingerprints WHERE key = ?", `${entityType}:${id}`);
  }

  #insert(table: LibrarySqlTableName, rows: readonly Record<string, SqlValue>[]): void {
    const columns = librarySqlColumns(table);
    const statement = `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns
      .map(() => "?")
      .join(", ")})`;
    for (const row of rows) {
      this.#sql.exec(statement, ...columns.map((column) => row[column] ?? null));
    }
  }

  /**
   * Runs the query inside a transaction that always rolls back, so that nothing it might write
   * stays, and reads at most the rows an answer holds.
   */
  #run(sql: string): Omit<LibraryQueryResult, "revision"> {
    let answer: Omit<LibraryQueryResult, "revision"> | undefined;
    try {
      this.ctx.storage.transactionSync(() => {
        const cursor = this.#sql.exec(sql);
        const columns = cursor.columnNames;
        const rows: SqlValue[][] = [];
        let characters = 0;
        let truncated = false;
        for (const raw of cursor.raw()) {
          if (rows.length >= LIBRARY_QUERY_MAX_ROWS || characters > MAX_ANSWER_CHARACTERS) {
            truncated = true;
            break;
          }
          const row = raw.map(cell);
          characters += JSON.stringify(row).length;
          rows.push(row);
        }
        answer = {
          columns,
          rows,
          idColumns: libraryQueryIdColumns(columns),
          truncated,
        };
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) {
        throw error;
      }
    }
    return answer!;
  }
}

/** A value an answer can carry: binary values are described, not sent. */
function cell(value: SqlStorageValue): SqlValue {
  if (value instanceof ArrayBuffer) {
    return `<${String(value.byteLength)} bytes>`;
  }
  return value;
}

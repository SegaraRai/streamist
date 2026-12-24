import {
  LIBRARY_QUERY_MAX_ROWS,
  LIBRARY_SQL_OWNED,
  entityKey,
  libraryQueryError,
  libraryQueryIdColumns,
  librarySqlColumns,
  librarySqlFingerprint,
  librarySqlRows,
  librarySqlSchema,
  librarySqlVersion,
  type LibraryQueryResult,
  type LibrarySqlTableName,
  type PublicLibraryEntity,
} from "@streamist/core";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import deleteFingerprint from "../sandbox-db/delete-fingerprint.sql";
import getFingerprint from "../sandbox-db/get-fingerprint.sql";
import getSandboxRevision from "../sandbox-db/get-sandbox-revision.sql";
import getSandboxVersion from "../sandbox-db/get-sandbox-version.sql";
import hasSandboxState from "../sandbox-db/has-sandbox-state.sql";
import initSandboxState from "../sandbox-db/init-sandbox-state.sql";
import listFingerprintKeys from "../sandbox-db/list-fingerprint-keys.sql";
import listSandboxObjects from "../sandbox-db/list-sandbox-objects.sql";
import { SANDBOX_STATE_SCHEMA } from "../sandbox-db/schema.ts";
import updateSandboxRevision from "../sandbox-db/update-sandbox-revision.sql";
import upsertFingerprint from "../sandbox-db/upsert-fingerprint.sql";
import { SYNC_DELTA_LIMIT } from "../sync/sync-history.ts";
import { fail, ok, queryUnavailable, type LibraryResult } from "./result.ts";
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
 * playback or sync. It catches up with the library before each query, writing only the records
 * that changed. That is a call of its own, so that when the platform stops one of the two, the
 * caller knows whether the query was at fault.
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

  /** Brings the tables up to date with the library, and answers the revision they are at. */
  async catchUp(request: {
    library: string;
    caller: LibraryCaller;
  }): Promise<LibraryResult<number>> {
    this.#catchingUp ??= this.#catchUp(request.library, request.caller).finally(() => {
      this.#catchingUp = null;
    });
    return this.#catchingUp;
  }

  /**
   * Runs one SELECT or WITH statement over the tables as they are. They must be at `revision` or
   * later, which {@link catchUp} answered: a release between the two calls may have emptied them.
   */
  async query(request: {
    sql: string;
    revision: number;
  }): Promise<LibraryResult<LibraryQueryResult>> {
    const invalid = libraryQueryError(request.sql);
    if (invalid) {
      return {
        ...fail(400, invalid),
        code: "invalid_query",
      };
    }
    const revision = this.#revision();
    if (revision < request.revision) {
      return queryUnavailable();
    }
    try {
      return ok({
        revision,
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
    const version = librarySqlVersion();
    if (
      hasSandboxState.runSync(this.#sql) &&
      getSandboxVersion.runSync(this.#sql)?.version === version
    ) {
      return;
    }
    this.ctx.storage.transactionSync(() => {
      for (const { name, type } of listSandboxObjects.runSync(this.#sql)) {
        this.#sql.exec(`DROP ${type === "view" ? "VIEW" : "TABLE"} IF EXISTS "${name}"`);
      }
      for (const statement of SANDBOX_STATE_SCHEMA) {
        this.#sql.exec(statement);
      }
      initSandboxState.runSync(this.#sql, {
        version,
      });
      for (const statement of librarySqlSchema()) {
        this.#sql.exec(statement);
      }
    });
  }

  #revision(): number {
    return getSandboxRevision.runSync(this.#sql)?.revision ?? 0;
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
        const key = entityKey(entity.entityType, entity.id);
        incoming.add(key);
        const rows = librarySqlRows(entity);
        const fingerprint = librarySqlFingerprint(rows);
        const stored = getFingerprint.runSync(this.#sql, {
          key,
        })?.fingerprint;
        if (stored === fingerprint) {
          continue;
        }
        this.#remove(entity.entityType, entity.id);
        for (const [table, tableRows] of Object.entries(rows)) {
          this.#insert(table as LibrarySqlTableName, tableRows);
        }
        upsertFingerprint.runSync(this.#sql, {
          key,
          fingerprint,
        });
      }
      const gone =
        changes.mode === "snapshot"
          ? listFingerprintKeys
              .runSync(this.#sql)
              .map(({ key }) => key)
              .filter((key) => !incoming.has(key))
          : changes.deleted.map(({ entityType, id }) => entityKey(entityType, id));
      for (const key of gone) {
        const separator = key.indexOf(":");
        this.#remove(key.slice(0, separator), key.slice(separator + 1));
      }
      updateSandboxRevision.runSync(this.#sql, {
        revision: changes.revision,
      });
    });
    return ok(changes.revision);
  }

  #remove(entityType: string, id: string): void {
    for (const { table, key } of LIBRARY_SQL_OWNED[
      entityType as PublicLibraryEntity["entityType"]
    ] ?? []) {
      this.#sql.exec(`DELETE FROM ${table} WHERE ${key} = ?`, id);
    }
    deleteFingerprint.runSync(this.#sql, {
      key: entityKey(entityType, id),
    });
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

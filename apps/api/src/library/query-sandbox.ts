import { entityKey, type PublicLibraryEntity } from "@streamist/core/library";
import {
  HISTORY_SQL_NAMES,
  PLAY_SQL_COLUMNS,
  LIBRARY_QUERY_MAX_ROWS,
  LIBRARY_SQL_OWNED,
  libraryQueryError,
  libraryQueryIdColumns,
  librarySqlColumns,
  librarySqlFingerprint,
  librarySqlRows,
  librarySqlSchema,
  librarySqlVersion,
  playSqlRow,
  type LibraryQueryResult,
  type LibrarySqlExtras,
  type LibrarySqlTableName,
} from "@streamist/core/library-sql";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import deleteFingerprint from "../sandbox-db/delete-fingerprint.sql";
import getFingerprint from "../sandbox-db/get-fingerprint.sql";
import getHistoryCursor from "../sandbox-db/get-history-cursor.sql";
import getSandboxRevision from "../sandbox-db/get-sandbox-revision.sql";
import getSandboxVersion from "../sandbox-db/get-sandbox-version.sql";
import hasSandboxState from "../sandbox-db/has-sandbox-state.sql";
import initSandboxState from "../sandbox-db/init-sandbox-state.sql";
import listFingerprintKeys from "../sandbox-db/list-fingerprint-keys.sql";
import listSandboxObjects from "../sandbox-db/list-sandbox-objects.sql";
import { SANDBOX_HISTORY_SCHEMA, SANDBOX_STATE_SCHEMA } from "../sandbox-db/schema.ts";
import updateHistoryCursor from "../sandbox-db/update-history-cursor.sql";
import updateSandboxRevision from "../sandbox-db/update-sandbox-revision.sql";
import upsertFingerprint from "../sandbox-db/upsert-fingerprint.sql";
import { SYNC_DELTA_LIMIT } from "../sync/sync-history.ts";
import type { playsAfter } from "./plays.ts";
import { fail, ok, queryUnavailable, type LibraryResult } from "./result.ts";
import type { LibraryCaller } from "./types.ts";

/** Maximum serialized response size in characters, in addition to the row limit. */
const MAX_ANSWER_CHARACTERS = 512 * 1024;

/** Number of entities fetched per `sqlExtras` batch to avoid holding the library DO for long. */
const EXTRAS_STEP = 500;

/** Idle retention duration (ms) before an unused sandbox deletes its local SQLite copy. */
const UNUSED_COPY_MS = 24 * 60 * 60 * 1000;

const HISTORY_SUFFIX = "/history";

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
 * Builds the sandbox Durable Object name for a profile. Callers with `history:read` use a
 * separate sandbox instance so callers without that scope cannot access play history tables.
 */
export function querySandboxName(
  libraryName: string,
  profileId: string | null,
  history: boolean,
): string {
  return `${libraryName}/${profileId ?? "owner"}${history ? HISTORY_SUFFIX : ""}`;
}

/**
 * Isolated read-only SQL replica of a single profile's library view for agent queries.
 * Contains only the profile's projected snapshot (never hidden tracks, jobs, or R2 keys), and
 * isolates heavy queries from playback and sync. Syncs incrementally via `catchUp` in a separate
 * RPC before `query` so callers can distinguish sync failures from query timeouts. Sandboxes with
 * the `/history` suffix also replicate play history.
 *
 * Unused sandboxes self-delete via alarm so deleted profiles, replaced libraries, and purged data
 * are not retained indefinitely.
 */
export class LibraryQuerySandbox extends DurableObject<Env> {
  readonly #sql: SqlStorage;
  readonly #history: boolean;
  #catchingUp: Promise<number> | null = null;

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);

    this.#sql = state.storage.sql;
    this.#history = state.id.name?.endsWith(HISTORY_SUFFIX) ?? false;

    void state.blockConcurrencyWhile(async () => {
      this.#prepare();
    });
  }

  /** Deletes the idle sandbox replica; the next query recreates it on demand. */
  override async alarm(): Promise<void> {
    if (!this.#catchingUp) {
      await this.ctx.storage.deleteAll();
    }
  }

  /** Syncs the sandbox tables to the library's latest revision and returns that revision. */
  async catchUp(request: { library: string; caller: LibraryCaller }): Promise<number> {
    this.#catchingUp ??= this.#catchUp(request.library, request.caller).finally(() => {
      this.#catchingUp = null;
    });
    return this.#catchingUp;
  }

  /**
   * Executes a single read-only SELECT or WITH query against the local replica. Requires the
   * replica to be at or past `request.revision` (from {@link catchUp}) in case a schema rebuild
   * reset the tables between calls.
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
      // Surface SQLite query errors (e.g., unknown column) directly to the caller.
      const message = error instanceof Error ? error.message.replace(/: SQLITE_\w+$/u, "") : "";
      const missing = /no such table: (?:main\.)?(\w+)/u.exec(message)?.[1]?.toLowerCase();
      const hint =
        !this.#history && missing && HISTORY_SQL_NAMES.includes(missing)
          ? ". Reading what was played takes the history:read scope."
          : "";
      return {
        ...fail(400, message ? message + hint : "The query failed."),
        code: "invalid_query",
      };
    }
  }

  /** Initializes sandbox tables, rebuilding them whenever the SQL schema version changes. */
  #prepare(): void {
    const tables = {
      history: this.#history,
    };
    const version = librarySqlVersion(tables);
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
      for (const statement of [
        ...SANDBOX_STATE_SCHEMA,
        ...(this.#history ? SANDBOX_HISTORY_SCHEMA : []),
      ]) {
        this.#sql.exec(statement);
      }
      initSandboxState.runSync(this.#sql, {
        version,
      });
      for (const statement of librarySqlSchema(tables)) {
        this.#sql.exec(statement);
      }
    });
  }

  #revision(): number {
    return getSandboxRevision.runSync(this.#sql)?.revision ?? 0;
  }

  async #catchUp(library: string, caller: LibraryCaller): Promise<number> {
    await this.ctx.storage.setAlarm(Date.now() + UNUSED_COPY_MS);
    // The copy may have been deleted while this object stayed in memory.
    this.#prepare();
    const revision = await this.#catchUpLibrary(library, caller);
    if (this.#history) {
      await this.#catchUpHistory(library, caller);
    }
    return revision;
  }

  /** Incrementally syncs play history, or resets and reloads it after a purge or visibility change. */
  async #catchUpHistory(library: string, caller: LibraryCaller): Promise<void> {
    for (;;) {
      const from = getHistoryCursor.runSync(this.#sql) ?? { version: "", seq: 0 };
      const step = (await this.env.LIBRARIES.getByName(library).playsAfter(
        caller,
        from,
      )) as ReturnType<typeof playsAfter>;
      this.ctx.storage.transactionSync(() => {
        if (step.restart) {
          this.#sql.exec("DELETE FROM plays");
        }
        for (const play of step.plays) {
          this.#insert("plays", [playSqlRow(play)]);
        }
        if (step.restart || step.cursor.seq !== from.seq) {
          updateHistoryCursor.runSync(this.#sql, step.cursor);
        }
      });
      if (!step.more) {
        return;
      }
    }
  }

  /** Applies library delta or snapshot updates since this sandbox's current revision. */
  async #catchUpLibrary(library: string, caller: LibraryCaller): Promise<number> {
    const after = this.#revision();
    const result = await this.env.LIBRARIES.getByName(library).sync(caller, {
      after,
      limit: SYNC_DELTA_LIMIT,
    });
    const changes = result.data as LibraryChanges;
    if (changes.revision === after) {
      return after;
    }
    // An entity that changes before its extras are read comes again with the next catch-up.
    const extras = await this.#extras(library, changes.entities);
    this.ctx.storage.transactionSync(() => {
      const incoming = new Set<string>();
      for (const entity of changes.entities) {
        const owned = LIBRARY_SQL_OWNED[entity.entityType];
        if (!owned) {
          continue;
        }
        const key = entityKey(entity.entityType, entity.id);
        incoming.add(key);
        const rows = librarySqlRows(entity, extras.get(entity.id));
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
    return changes.revision;
  }

  async #extras(
    library: string,
    entities: readonly PublicLibraryEntity[],
  ): Promise<Map<string, LibrarySqlExtras>> {
    const ids = entities.flatMap(({ entityType, id }) =>
      entityType === "track" || entityType === "image" || entityType === "attachment" ? [id] : [],
    );
    const extras = new Map<string, LibrarySqlExtras>();
    for (let index = 0; index < ids.length; index += EXTRAS_STEP) {
      const step = await this.env.LIBRARIES.getByName(library).sqlExtras(
        ids.slice(index, index + EXTRAS_STEP),
      );
      for (const [id, extra] of Object.entries(step)) {
        extras.set(id, extra);
      }
    }
    return extras;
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

  #insert(table: LibrarySqlTableName | "plays", rows: readonly Record<string, SqlValue>[]): void {
    const columns = table === "plays" ? PLAY_SQL_COLUMNS : librarySqlColumns(table);
    const statement = `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns
      .map(() => "?")
      .join(", ")})`;
    for (const row of rows) {
      this.#sql.exec(statement, ...columns.map((column) => row[column] ?? null));
    }
  }

  /**
   * Executes `sql` inside a transaction that always rolls back so writes cannot persist, and caps
   * output at the row and character limits.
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

/** Converts a SQLite cell value to a JSON-safe scalar, replacing blobs with a byte-length placeholder. */
function cell(value: SqlStorageValue): SqlValue {
  if (value instanceof ArrayBuffer) {
    return `<${String(value.byteLength)} bytes>`;
  }
  return value;
}

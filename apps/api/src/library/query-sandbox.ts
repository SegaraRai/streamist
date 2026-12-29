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
  type LibrarySqlTableName,
} from "@streamist/core/library-sql";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import deleteFingerprint from "../sandbox-db/delete-fingerprint.sql";
import getFingerprint from "../sandbox-db/get-fingerprint.sql";
import getHistoryCursor from "../sandbox-db/get-history-cursor.sql";
import getSandboxPosition from "../sandbox-db/get-sandbox-position.sql";
import getSandboxVersion from "../sandbox-db/get-sandbox-version.sql";
import hasSandboxState from "../sandbox-db/has-sandbox-state.sql";
import initSandboxState from "../sandbox-db/init-sandbox-state.sql";
import listFingerprintKeys from "../sandbox-db/list-fingerprint-keys.sql";
import listSandboxObjects from "../sandbox-db/list-sandbox-objects.sql";
import {
  SANDBOX_HISTORY_SCHEMA,
  SANDBOX_STATE_SCHEMA,
  SANDBOX_VERSION,
} from "../sandbox-db/schema.ts";
import updateHistoryCursor from "../sandbox-db/update-history-cursor.sql";
import updateSandboxPosition from "../sandbox-db/update-sandbox-position.sql";
import upsertFingerprint from "../sandbox-db/upsert-fingerprint.sql";
import {
  copyRequests,
  type CopiedEntity,
  type copyEntities,
  type CopyPosition,
  type CopyStep,
} from "./changes.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import type { playsAfter } from "./plays.ts";
import { fail, ok, queryUnavailable, type LibraryResult } from "./result.ts";
import type { LibraryCaller } from "./types.ts";

/** Maximum serialized response size in characters, in addition to the row limit. */
const MAX_ANSWER_CHARACTERS = 512 * 1024;

/** Maximum reconciliation retries when the library changes concurrently during a managed-profile sandbox sync. */
const MAX_COMPARISONS = 10;

/** Idle retention duration (ms) before an unused sandbox deletes its local SQLite copy. */
const UNUSED_COPY_MS = 24 * 60 * 60 * 1000;

const HISTORY_SUFFIX = "/history";

const ROLLBACK = Symbol("rollback");

type SqlValue = string | number | null;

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
    // Another caller's changes may be half copied.
    await this.#catchingUp?.catch(() => {});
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
    const version = `${String(SANDBOX_VERSION)}:${librarySqlVersion(tables)}`;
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
    return getSandboxPosition.runSync(this.#sql)?.revision ?? 0;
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

  /** Syncs incremental changes since the sandbox's current cursor in memory-bounded batches. */
  async #catchUpLibrary(name: string, caller: LibraryCaller): Promise<number> {
    const library = this.env.LIBRARIES.getByName(name);
    let comparisons = 0;
    for (;;) {
      const position = getSandboxPosition.runSync(this.#sql)!;
      const step = (await library.copyStep(caller, position)) as CopyStep;
      if (step.kind === "unchanged") {
        return position.revision;
      }
      if (step.kind === "changes") {
        this.#apply(step.entities, step.gone, {
          cursor: step.position.cursor,
          revision: step.more ? 0 : step.position.revision,
        });
        if (!step.more) {
          return step.position.revision;
        }
        continue;
      }
      if (comparisons === MAX_COMPARISONS) {
        throw new Error("Library changed repeatedly during sandbox sync");
      }
      comparisons += 1;
      if (await this.#compare(library, caller, step)) {
        return step.position.revision;
      }
    }
  }

  /**
   * Reconciles the sandbox to match a managed profile's visible entities. Returns false if the
   * library changed concurrently and reconciliation must be retried.
   */
  async #compare(
    library: DurableObjectStub<LibraryDurableObject>,
    caller: LibraryCaller,
    { visible, position }: Extract<CopyStep, { kind: "visible" }>,
  ): Promise<boolean> {
    const held = new Set(listFingerprintKeys.runSync(this.#sql).map(({ key }) => key));
    const { cursor } = getSandboxPosition.runSync(this.#sql)!;
    // Visible playlist tracks also depend on profile visibility rules.
    const wanted = visible.filter(
      ({ key, changed }) => changed || !held.has(key) || key.startsWith("playlist:"),
    );
    for (const { key } of visible) {
      held.delete(key);
    }
    this.#apply([], [...held], { cursor, revision: 0 });
    let complete = true;
    for (const request of copyRequests(wanted)) {
      const { entities, revision } = (await library.copyEntities(
        caller,
        request.map(({ id }) => id),
      )) as ReturnType<typeof copyEntities>;
      complete &&= revision === position.revision;
      // Omit images that have no renditions.
      const found = new Set<string>(entities.map(({ entity }) => entity.id));
      this.#apply(
        entities,
        request.flatMap(({ id, key }) => (found.has(id) ? [] : [key])),
        {
          cursor,
          revision: 0,
        },
      );
    }
    this.#apply([], [], {
      cursor: position.cursor,
      revision: complete ? position.revision : 0,
    });
    return complete;
  }

  #apply(entities: readonly CopiedEntity[], gone: readonly string[], position: CopyPosition): void {
    this.ctx.storage.transactionSync(() => {
      for (const { entity, extras } of entities) {
        if (!LIBRARY_SQL_OWNED[entity.entityType]) {
          continue;
        }
        const key = entityKey(entity.entityType, entity.id);
        const rows = librarySqlRows(entity, extras);
        const fingerprint = librarySqlFingerprint(rows);
        if (getFingerprint.runSync(this.#sql, { key })?.fingerprint === fingerprint) {
          continue;
        }
        this.#remove(key);
        for (const [table, tableRows] of Object.entries(rows)) {
          this.#insert(table as LibrarySqlTableName, tableRows);
        }
        upsertFingerprint.runSync(this.#sql, {
          key,
          fingerprint,
        });
      }
      for (const key of gone) {
        this.#remove(key);
      }
      updateSandboxPosition.runSync(this.#sql, position);
    });
  }

  #remove(key: string): void {
    const separator = key.indexOf(":");
    const entityType = key.slice(0, separator) as PublicLibraryEntity["entityType"];
    for (const { table, key: column } of LIBRARY_SQL_OWNED[entityType] ?? []) {
      this.#sql.exec(`DELETE FROM ${table} WHERE ${column} = ?`, key.slice(separator + 1));
    }
    deleteFingerprint.runSync(this.#sql, {
      key,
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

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
  type TrackTexts,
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

/** How much of a query's answer is sent at most, besides its row limit. */
const MAX_ANSWER_CHARACTERS = 512 * 1024;

/** The tracks whose texts are asked for at once, so that no step holds the library for long. */
const TEXTS_STEP = 500;

/** How long a copy outlives its last query. */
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
 * The name of the copy that a caller queries. Callers that may read the history have a copy of
 * their own, so that the one the others query holds no record of what was played.
 */
export function querySandboxName(
  libraryName: string,
  profileId: string | null,
  history: boolean,
): string {
  return `${libraryName}/${profileId ?? "owner"}${history ? HISTORY_SUFFIX : ""}`;
}

/**
 * A copy of one profile's view of a library as SQL tables, where agents run read-only queries.
 * It holds only what that profile's snapshot holds, never the library's own tables, so a query
 * cannot reach hidden music, jobs or storage keys; and a heavy query stalls only this object, not
 * playback or sync. It catches up with the library before each query, writing only the records
 * that changed. That is a call of its own, so that when the platform stops one of the two, the
 * caller knows whether the query was at fault. A copy named by {@link querySandboxName} for the
 * history also holds what the profile played.
 *
 * A copy that is no longer queried deletes itself: nothing else knows of the one that a deleted
 * profile or a replaced library leaves, and one that stayed would still hold what was erased since.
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

  /** Deletes the copy, unused for a while. The next query makes it again. */
  override async alarm(): Promise<void> {
    if (!this.#catchingUp) {
      await this.ctx.storage.deleteAll();
    }
  }

  /** Brings the tables up to date with the library, and answers the revision they are at. */
  async catchUp(request: { library: string; caller: LibraryCaller }): Promise<number> {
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

  /** Creates the tables, or builds them again when they are of another version. */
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

  /** Copies the plays that arrived since, or all of them after some were erased or hidden. */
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

  /** Applies what changed in the library since this copy's revision. */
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
    // A track that changes before its texts are read comes again with the next catch-up.
    const texts = await this.#trackTexts(library, changes.entities);
    this.ctx.storage.transactionSync(() => {
      const incoming = new Set<string>();
      for (const entity of changes.entities) {
        const owned = LIBRARY_SQL_OWNED[entity.entityType];
        if (!owned) {
          continue;
        }
        const key = entityKey(entity.entityType, entity.id);
        incoming.add(key);
        const rows = librarySqlRows(entity, texts.get(entity.id));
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

  async #trackTexts(
    library: string,
    entities: readonly PublicLibraryEntity[],
  ): Promise<Map<string, TrackTexts>> {
    const ids = entities.flatMap((entity) => (entity.entityType === "track" ? [entity.id] : []));
    const texts = new Map<string, TrackTexts>();
    for (let index = 0; index < ids.length; index += TEXTS_STEP) {
      const step = await this.env.LIBRARIES.getByName(library).trackTexts(
        ids.slice(index, index + TEXTS_STEP),
      );
      for (const [id, text] of Object.entries(step)) {
        texts.set(id, text);
      }
    }
    return texts;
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

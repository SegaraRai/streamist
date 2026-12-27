import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const migrationsFolder = new URL("../migrations/", import.meta.url);
const migrationFiles = readdirSync(migrationsFolder)
  .filter((name) => name.endsWith(".sql"))
  .toSorted();

/** Applies the accounts migrations from the number `from` up to the one before `until`. */
export function migrateAccounts(db: DatabaseSync, { from = "", until = "9999" } = {}): void {
  for (const name of migrationFiles) {
    if (name >= from && name < until) {
      db.exec(readFileSync(new URL(name, migrationsFolder), "utf8"));
    }
  }
}

/** Opens an in-memory SQLite database with every accounts migration applied. */
export function openAccountsDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrateAccounts(db);
  return db;
}

interface FakeD1Statement {
  bind(...values: unknown[]): FakeD1Statement;
  all(): Promise<{
    results: Record<string, unknown>[];
    success: true;
    meta: {
      changes: number;
    };
  }>;
  first(): Promise<Record<string, unknown> | null>;
  run(): Promise<{
    results: [];
    success: true;
    meta: {
      changes: number;
    };
  }>;
}

function toSqlValue(value: unknown): SQLInputValue {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  return value as SQLInputValue;
}

/**
 * Wraps a `node:sqlite` database in the Cloudflare D1 surface that Reylo and raw D1 callers use.
 * Reylo detects D1 from `batch` on the database and `first` on the prepared statement.
 */
export function fakeD1(db: DatabaseSync): D1Database {
  const prepare = (sql: string): FakeD1Statement => {
    const bound = (values: SQLInputValue[]): FakeD1Statement => ({
      bind: (...next: unknown[]) => bound(next.map(toSqlValue)),
      all: async () => {
        const results = db.prepare(sql).all(...values) as Record<string, unknown>[];
        const { changes } = db.prepare("SELECT changes() AS changes").get() as { changes: number };
        return {
          results,
          success: true,
          meta: { changes },
        };
      },
      first: async () =>
        (db.prepare(sql).get(...values) as Record<string, unknown> | undefined) ?? null,
      run: async () => {
        const result = db.prepare(sql).run(...values);
        return {
          results: [],
          success: true,
          meta: {
            changes: Number(result.changes),
          },
        };
      },
    });
    return bound([]);
  };

  return {
    prepare,
    batch: async (statements: FakeD1Statement[]) => {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) {
          results.push(await statement.all());
        }
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

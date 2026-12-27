import type { SqlColumn, SqlTable, SqlType, SqlView } from "./columns.ts";
import { fingerprint } from "./fingerprint.ts";
import { PLAYS_SQL_TABLE, TRACK_PLAYS_SQL_VIEW } from "./history.ts";
import { LIBRARY_SQL_TABLES } from "./tables.ts";
import { LIBRARY_SQL_VIEWS } from "./views.ts";

/**
 * Increment when {@link librarySqlRows} changes row serialization without changing DDL.
 * Table and view DDL changes are automatically reflected by {@link librarySqlVersion}.
 */
const LIBRARY_SQL_ROWS_VERSION = 1;

/** Options controlling optional tables in a SQL schema instance. */
interface LibrarySqlOptions {
  /** Include play history tables (requires `history:read`). */
  history?: boolean;
}

const sqlTables = ({ history }: LibrarySqlOptions): readonly SqlTable[] =>
  history ? [...LIBRARY_SQL_TABLES, PLAYS_SQL_TABLE] : LIBRARY_SQL_TABLES;

const sqlViews = ({ history }: LibrarySqlOptions): readonly SqlView[] =>
  history ? [...LIBRARY_SQL_VIEWS, TRACK_PLAYS_SQL_VIEW] : LIBRARY_SQL_VIEWS;

/** Returns all `CREATE TABLE`, `CREATE INDEX`, and `CREATE VIEW` DDL statements. */
export function librarySqlSchema(options: LibrarySqlOptions = {}): string[] {
  return [
    ...sqlTables(options).map(
      (table) =>
        `CREATE TABLE ${table.name} (${table.columns
          .map((column) => `${column.name} ${column.type}`)
          .join(", ")}, PRIMARY KEY (${table.primaryKey.join(", ")})) WITHOUT ROWID`,
    ),
    ...sqlTables(options).flatMap((table) =>
      (table.indexes ?? []).map(
        (columns) =>
          `CREATE INDEX ${table.name}_by_${columns.join("_")} ON ${table.name} (${columns.join(", ")})`,
      ),
    ),
    ...sqlViews(options).map((view) => `CREATE VIEW ${view.name} AS ${view.select}`),
  ];
}

/**
 * Computes a schema version fingerprint from the DDL statements and row version.
 * Existing copies with a mismatched version are rebuilt automatically.
 */
export function librarySqlVersion(options: LibrarySqlOptions = {}): string {
  return fingerprint(JSON.stringify([LIBRARY_SQL_ROWS_VERSION, librarySqlSchema(options)]));
}

/** Returns the public table and view names exposed to SQL queries. */
export function librarySqlTableNames(): string[] {
  return librarySqlSchemaInfo().map(({ name }) => name);
}

/** Returns structured schema metadata (tables, views, and columns) exposed to SQL queries. */
export function librarySqlSchemaInfo(options: LibrarySqlOptions = {}): {
  name: string;
  kind: "table" | "view";
  columns: { name: string; type: SqlType; description?: string }[];
}[] {
  const columns = (list: readonly SqlColumn[]) =>
    list.map((column) => ({
      name: column.name,
      type: column.type,
      ...(column.doc && { description: column.doc }),
    }));
  return [
    ...sqlTables(options)
      .filter((table) => !table.internal)
      .map((table) => ({
        name: table.name,
        kind: "table" as const,
        columns: columns(table.columns),
      })),
    ...sqlViews(options).map((view) => ({
      name: view.name,
      kind: "view" as const,
      columns: columns(view.columns),
    })),
  ];
}

/** Environment-specific SQLite caveats and Durable Object limits appended to schema docs. */
export const LIBRARY_SQL_NOTES: readonly string[] = [
  "Queries run on SQLite in a Cloudflare Durable Object, whose limits are lower than SQLite's defaults.",
  "LIKE and GLOB patterns hold at most 50 bytes, about 16 Japanese characters: find longer text with instr(lower(title), lower('text')) > 0, as instr() is case-sensitive.",
  "LIKE and lower() fold the case of ASCII letters only, and text compares exactly otherwise: full and half width, accents and kana differ. Search finds text regardless of these.",
  "UNION, INTERSECT and EXCEPT join at most 5 SELECTs: list more values with VALUES (1), (2), and join more SELECTs in groups, each a subquery in FROM.",
  "REGEXP, median() and percentile() do not exist. Window functions and the JSON functions do.",
];

/** Formats a plain-text schema summary and environment notes for query authors. */
export function librarySqlSchemaDescription(options: LibrarySqlOptions = {}): string {
  const describe = (name: string, columns: readonly SqlColumn[]) =>
    `${name}(${columns.map((column) => (column.doc ? `${column.name}: ${column.doc}` : column.name)).join(", ")})`;
  return [
    ...sqlTables(options)
      .filter((table) => !table.internal)
      .map((table) => describe(table.name, table.columns)),
    ...sqlViews(options).map((view) => describe(view.name, view.columns)),
    "",
    ...LIBRARY_SQL_NOTES,
  ].join("\n");
}

import type { SqlColumn, SqlTable, SqlType, SqlView } from "./columns.ts";
import { fingerprint } from "./fingerprint.ts";
import { PLAYS_SQL_TABLE, TRACK_PLAYS_SQL_VIEW } from "./history.ts";
import { LIBRARY_SQL_TABLES } from "./tables.ts";
import { LIBRARY_SQL_VIEWS } from "./views.ts";

/**
 * Bumped when {@link librarySqlRows} fills the same columns differently. A changed table or view
 * needs no bump: {@link librarySqlVersion} covers it.
 */
const LIBRARY_SQL_ROWS_VERSION = 1;

/** Which tables a copy holds. */
export interface LibrarySqlOptions {
  /** With what was played, which only `history:read` may read. */
  history?: boolean;
}

const sqlTables = ({ history }: LibrarySqlOptions): readonly SqlTable[] =>
  history ? [...LIBRARY_SQL_TABLES, PLAYS_SQL_TABLE] : LIBRARY_SQL_TABLES;

const sqlViews = ({ history }: LibrarySqlOptions): readonly SqlView[] =>
  history ? [...LIBRARY_SQL_VIEWS, TRACK_PLAYS_SQL_VIEW] : LIBRARY_SQL_VIEWS;

/** The statements that create the tables and views. */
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
 * What a copy of the tables was built as: a copy of another version is built again. It comes from
 * the statements themselves, so a table cannot change while existing copies keep their old one.
 */
export function librarySqlVersion(options: LibrarySqlOptions = {}): string {
  return fingerprint(JSON.stringify([LIBRARY_SQL_ROWS_VERSION, librarySqlSchema(options)]));
}

/** The names of the tables and views a query reads. */
export function librarySqlTableNames(): string[] {
  return librarySqlSchemaInfo().map(({ name }) => name);
}

/** The tables and views a query reads, with each column's type and meaning. */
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

/** What a query runs into that neither the tables nor SQLite's own documentation tell. */
export const LIBRARY_SQL_NOTES: readonly string[] = [
  "Queries run on SQLite in a Cloudflare Durable Object, whose limits are lower than SQLite's defaults.",
  "LIKE and GLOB patterns hold at most 50 bytes, about 16 Japanese characters: find longer text with instr(lower(title), lower('text')) > 0, as instr() is case-sensitive.",
  "LIKE and lower() fold the case of ASCII letters only, and text compares exactly otherwise: full and half width, accents and kana differ. Search finds text regardless of these.",
  "UNION, INTERSECT and EXCEPT join at most 5 SELECTs: list more values with VALUES (1), (2), and join more SELECTs in groups, each a subquery in FROM.",
  "REGEXP, median() and percentile() do not exist. Window functions and the JSON functions do.",
];

/** The tables and views a query reads, described for whoever writes it. */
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

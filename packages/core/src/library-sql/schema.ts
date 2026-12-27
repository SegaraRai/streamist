import type { SqlColumn, SqlTable, SqlType, SqlView } from "./columns.ts";
import { fingerprint } from "./fingerprint.ts";
import { HISTORY_SQL_NAMES, PLAYS_SQL_TABLE, TRACK_PLAYS_SQL_VIEW } from "./history.ts";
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

/**
 * Formats the tables and views as Markdown for the queries guide. Without `history`, it says what
 * would show the history tables instead of describing them.
 */
export function librarySqlSchemaMarkdown(options: LibrarySqlOptions = {}): string {
  const names = HISTORY_SQL_NAMES.map((name) => `\`${name}\``).join(" and ");
  return [
    ...librarySqlSchemaInfo(options).map(
      ({ name, columns }) =>
        `### ${name}\n\n${columns
          .map((column) =>
            column.description
              ? `\`${column.name}\` (${column.description})`
              : `\`${column.name}\``,
          )
          .join(", ")}`,
    ),
    ...(options.history
      ? []
      : [
          `Playback history is in ${names}, which need the permission to see it. The user can give it under Connected apps in Settings.`,
        ]),
  ].join("\n\n");
}

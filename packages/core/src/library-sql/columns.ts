export type SqlType = "TEXT" | "INTEGER" | "REAL";

export interface SqlColumn {
  name: string;
  type: SqlType;
  /** Column description shown to users and agents writing SQL queries. */
  doc?: string;
}

export interface SqlTable {
  name: string;
  columns: readonly SqlColumn[];
  primaryKey: readonly string[];
  /** Column sets indexed for view joins and lookups. */
  indexes?: readonly (readonly string[])[];
  /** Internal backing table omitted from the public schema (exposed via a view instead). */
  internal?: true;
}

export interface SqlView {
  name: string;
  select: string;
  columns: readonly SqlColumn[];
}

export const text = (name: string, doc?: string): SqlColumn => ({
  name,
  type: "TEXT",
  ...(doc && { doc }),
});

export const integer = (name: string, doc?: string): SqlColumn => ({
  name,
  type: "INTEGER",
  ...(doc && { doc }),
});

export const real = (name: string, doc?: string): SqlColumn => ({
  name,
  type: "REAL",
  ...(doc && { doc }),
});

/** SQLite has no booleans: 1 or 0. */
export const bool = (value: boolean) => (value ? 1 : 0);

export const timestamps = [text("created_at", "ISO 8601"), text("updated_at", "ISO 8601")];

export type SqlType = "TEXT" | "INTEGER" | "REAL";

export interface SqlColumn {
  name: string;
  type: SqlType;
  /** What the column holds, for the people and agents who write queries. */
  doc?: string;
}

export interface SqlTable {
  name: string;
  columns: readonly SqlColumn[];
  primaryKey: readonly string[];
  /** Columns that the views look rows up by. */
  indexes?: readonly (readonly string[])[];
  /** Hidden from the schema agents read: a view shows it. */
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

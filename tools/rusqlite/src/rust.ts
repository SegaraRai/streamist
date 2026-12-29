import type { QueryEntry, Type } from "reylo/generator";

type Slot = {
  name: string;
  type: Type;
  nullable?: boolean;
};

const KEYWORDS = new Set(["type", "ref", "match", "move", "self", "use", "where", "in", "as"]);

const words = (name: string): string[] => name.split(/[^A-Za-z0-9]+/u).filter(Boolean);

const pascal = (name: string): string =>
  words(name)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");

/** A column or parameter as a Rust field, in snake case. */
function field(name: string): string {
  const snake = name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toLowerCase();
  if (!/^[a-z_][a-z0-9_]*$/u.test(snake)) {
    throw new Error(`"${name}" is not a valid Rust field identifier; alias the column with AS`);
  }
  return KEYWORDS.has(snake) ? `r#${snake}` : snake;
}

/** Maps a SQL column or parameter type to its corresponding Rust/rusqlite type, preferring declared column types. */
function rustType(type: Type): "i64" | "f64" | "String" | "Vec<u8>" {
  switch ("label" in type ? type.label?.toUpperCase() : undefined) {
    case "INTEGER":
      return "i64";
    case "REAL":
      return "f64";
    case "TEXT":
      return "String";
    case "BLOB":
      return "Vec<u8>";
  }
  switch (type.kind) {
    case "integer":
    case "boolean":
      return "i64";
    case "float":
      return "f64";
    case "string":
      return "String";
    case "bytes":
      return "Vec<u8>";
    default:
      throw new Error(`the type is ${type.kind}, which needs a CAST`);
  }
}

const BORROWED: Record<string, string> = {
  String: "&'a str",
  "Vec<u8>": "&'a [u8]",
};

/** Parses explicit Rust type overrides from SQL comments (`-- @type col Type` or `-- @type :param Type`). */
function typesGiven(raw: string): Map<string, string> {
  return new Map(
    [...raw.matchAll(/^-- @type (\S+) (.+)$/gmu)].map((match) => [match[1]!, match[2]!.trim()]),
  );
}

function typed(slot: Slot, given: Map<string, string>, borrow: boolean): string {
  const as = given.get(borrow ? `:${slot.name}` : slot.name);
  if (as) {
    return as;
  }
  let type: string;
  try {
    type = rustType(slot.type);
  } catch (error) {
    throw new Error(`${slot.name}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (borrow) {
    type = BORROWED[type] ?? type;
  }
  return slot.nullable ? `Option<${type}>` : type;
}

/** Generates a Rust parameter struct and `run()` method for a SQL query. */
export function rustQuery(query: QueryEntry): string {
  const { descriptor, text } = query;
  const given = typesGiven(query.raw);
  const name = pascal(
    query.file
      .split("/")
      .at(-1)!
      .replace(/\.sql$/u, ""),
  );
  const parameters = (descriptor.params as Slot[]).map((slot) => ({
    field: field(slot.name),
    type: typed(slot, given, true),
  }));
  // Numbered, so that a parameter that is used twice is bound once.
  const sql = text.strings
    .map((part, index) => part + (text.slots[index] ? `?${text.slots[index].index + 1}` : ""))
    .join("")
    .replaceAll(/^\s*--.*\n/gmu, "")
    .trim()
    .replace(/;$/u, "");
  const lifetime = parameters.some(({ type }) => type.includes("'a")) ? "<'a>" : "";
  const binds = `params![${parameters.map((each) => `self.${each.field}`).join(", ")}]`;
  const fields = parameters.map((each) => `pub ${each.field}: ${each.type},`).join("\n");
  const lines = [
    `/// \`${query.file.split("/").at(-1)}\``,
    "#[derive(Clone, Copy, Debug)]",
    parameters.length > 0 ? `pub struct ${name}${lifetime} {\n${fields}\n}` : `pub struct ${name};`,
  ];

  const { result } = descriptor;
  const columns = result?.kind === "table" ? (result.columns as Slot[]) : [];
  const named = new Set([
    ...(descriptor.params as Slot[]).map((slot) => `:${slot.name}`),
    ...columns.map((slot) => slot.name),
  ]);
  for (const other of given.keys()) {
    if (!named.has(other)) {
      throw new Error(`unknown column or parameter "${other}" in @type annotation`);
    }
  }
  let returned = "usize";
  let body = `connection.prepare_cached(Self::SQL)?.execute(${binds})`;
  if (columns.length > 0) {
    let row: string;
    let read: string;
    if (columns.length === 1) {
      // The value alone, without a struct around it.
      row = typed(columns[0]!, given, false);
      read = "|row| row.get(0)";
    } else {
      row = `${name}Row`;
      const values = columns.map((column, index) => `${field(column.name)}: row.get(${index})?`);
      read = `|row| Ok(${row} { ${values.join(", ")} })`;
      const members = columns.map(
        (each) => `pub ${field(each.name)}: ${typed(each, given, false)},`,
      );
      lines.push(`#[derive(Clone, Debug)]\npub struct ${row} {\n${members.join("\n")}\n}`);
    }
    const statement = "connection.prepare_cached(Self::SQL)?";
    switch (result.cardinality) {
      case "one":
        returned = row;
        body = `${statement}.query_row(${binds}, ${read})`;
        break;
      case "at_most_one":
        returned = `Option<${row}>`;
        body = `${statement}.query_row(${binds}, ${read}).optional()`;
        break;
      default:
        returned = `Vec<${row}>`;
        body = `${statement}.query_map(${binds}, ${read})?.collect()`;
    }
  }
  lines.push(
    `impl ${name}${lifetime ? "<'_>" : ""} {
      pub const SQL: &str = r#"${sql}"#;

      pub fn run(&self, connection: &Connection) -> rusqlite::Result<${returned}> {
        ${body}
      }
    }`,
  );
  return lines.join("\n");
}

export function rustFile(queries: readonly QueryEntry[]): string {
  const failures: string[] = [];
  const parts = queries.map((query) => {
    try {
      return rustQuery(query);
    } catch (error) {
      failures.push(`${query.file}: ${(error as Error).message}`);
      return "";
    }
  });
  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }
  const code = parts.join("\n\n");
  const imports = [
    "Connection",
    ...(code.includes(".optional()") ? ["OptionalExtension"] : []),
    "params",
  ];
  return `// Written by \`vp run fix\` from the files in \`queries/\`; do not edit.

use rusqlite::{${imports.join(", ")}};

${code}
`;
}

import type { SqlStorage, SqlStorageValue } from "@cloudflare/workers-types";
import type { Query } from "reylo";

/**
 * Executes a query and yields rows lazily as an iterator, avoiding loading the full result set into
 * memory like `runSync`.
 */
export function* eachRow<Params, Row>(
  sql: SqlStorage,
  query: Query<Params, Row, "many", "sqlite">,
  params: Params,
): Generator<Row> {
  const standard = query["~standard"].query;
  const columns = standard.columns!;
  for (const row of sql.exec(standard.text, ...(standard.encode(params) as SqlStorageValue[]))) {
    yield Object.fromEntries(
      columns.map((column) => {
        const value = row[column.name] as string | number | null;
        return [column.name, value === null ? null : column.decode(value)];
      }),
    ) as Row;
  }
}

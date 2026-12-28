import type { SqlStorage, SqlStorageValue } from "@cloudflare/workers-types";
import type { Query } from "reylo";

/**
 * Runs a query and gives its rows one by one, so that they are never in memory at once, as `runSync`
 * would have them.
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

import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type { Env } from "../../src/env.ts";
import type { LibraryDurableObject } from "../../src/library/durable-object.ts";
import { LibraryQuerySandbox } from "../../src/library/query-sandbox.ts";

/** Opens a query sandbox over in-memory SQLite that copies `library`. */
export function openSandbox(library: LibraryDurableObject) {
  const db = new DatabaseSync(":memory:");
  const state = {
    id: {
      name: "library/owner",
    },
    blockConcurrencyWhile: (init: () => Promise<void>) => init(),
    storage: {
      setAlarm: async () => {},
      transactionSync<T>(run: () => T): T {
        db.exec("BEGIN");
        try {
          const result = run();
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      sql: {
        databaseSize: 0,
        exec(sql: string, ...values: SQLInputValue[]) {
          const statement = db.prepare(sql);
          const columnNames = statement.columns().map(({ name }) => name);
          if (columnNames.length === 0) {
            statement.run(...values);
          }
          return {
            columnNames,
            toArray: () => (columnNames.length > 0 ? statement.all(...values) : []),
            raw() {
              statement.setReturnArrays(true);
              return statement.iterate(...values);
            },
          };
        },
      },
    },
  } as unknown as DurableObjectState;
  const env = {
    LIBRARIES: {
      getByName: () => library,
    },
  } as unknown as Env;
  return {
    db,
    sandbox: new LibraryQuerySandbox(state, env),
  };
}

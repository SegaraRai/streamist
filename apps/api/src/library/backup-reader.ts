import type { SqlStorageValue } from "@cloudflare/workers-types";
import { z } from "zod";

const BackupHeadSchema = z.object({
  kind: z.literal("streamist.library-backup"),
  schemaVersion: z.literal(1),
  createdAt: z.iso.datetime(),
  revision: z.int().nonnegative(),
  schema: z.array(
    z.object({
      type: z.string(),
      name: z.string(),
      tbl_name: z.string(),
      sql: z.string().nullable(),
    }),
  ),
});

export type BackupHead = z.infer<typeof BackupHeadSchema>;

export interface BackupHandlers {
  head(head: BackupHead): void;
  row(table: string, row: Record<string, SqlStorageValue>): void;
}

/** What separates the head of a backup from its tables, and one table from the next. */
const TABLES = '],"tables":[';
const NEXT_TABLE = ']},{"name":"';
const END = "]}]}";

function decodeValue(value: unknown): SqlStorageValue {
  if (value !== null && typeof value === "object") {
    const { type, base64 } = value as { type?: unknown; base64?: unknown };
    if (type !== "bytes" || typeof base64 !== "string") {
      throw new Error("The backup holds a value of an unknown type");
    }
    return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)).buffer;
  }
  return value as SqlStorageValue;
}

/**
 * Reads a library backup line by line, because a large one does not fit in memory. `backup` in
 * maintenance.ts starts each row on a line of its own. What separates tables follows the row
 * before it, and cannot occur within a row: quotes in its text are escaped, and no value of a row
 * is an array.
 */
export async function readLibraryBackup(
  body: ReadableStream<Uint8Array>,
  handlers: BackupHandlers,
): Promise<void> {
  let table: string | null = null;
  let started = false;
  let ended = false;

  /** Reads the tables a line opens; the last one's rows follow, unless the backup ends here. */
  const openTables = (json: string) => {
    ended = json.endsWith(END);
    const tables = z
      .array(z.object({ name: z.string().optional() }))
      .parse(JSON.parse(ended ? json.slice(0, -1) : `${json}]}]`));
    table = tables.at(-1)?.name ?? null;
  };
  const read = (line: string) => {
    if (!started) {
      const split = line.indexOf(TABLES);
      if (split < 0) {
        throw new Error("This is not a library backup");
      }
      handlers.head(BackupHeadSchema.parse(JSON.parse(`${line.slice(0, split)}]}`)));
      started = true;
      openTables(line.slice(split + TABLES.length - 1));
      return;
    }
    if (ended || table === null) {
      throw new Error("The backup goes on after its end");
    }
    let row = line;
    let rest = "";
    if (line.endsWith(",")) {
      row = line.slice(0, -1);
    } else {
      const next = line.indexOf(NEXT_TABLE);
      const split = next < 0 && line.endsWith(END) ? line.length - END.length : next;
      if (split < 0) {
        throw new Error("The backup is cut off");
      }
      row = line.slice(0, split);
      rest = line.slice(split);
    }
    handlers.row(
      table,
      Object.fromEntries(
        Object.entries(JSON.parse(row) as Record<string, unknown>).map(([column, value]) => [
          column,
          decodeValue(value),
        ]),
      ),
    );
    if (rest) {
      openTables(`[{"rows":[${rest}`);
    }
  };

  const reader = body
    .pipeThrough(new DecompressionStream("gzip") as ReadableWritablePair<Uint8Array, Uint8Array>)
    .getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      read(line);
    }
    if (done) {
      break;
    }
  }
  if (pending || !ended) {
    throw new Error("The backup is cut off");
  }
}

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

/** Delimiters separating the backup header from tables and individual tables from one another. */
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
 * Streams and parses a library backup line by line so large backups do not need to fit in memory.
 * `backup` in maintenance.ts emits one row per line; table delimiters follow the preceding row and
 * cannot appear inside a row because strings are JSON-escaped and no column value is an array.
 */
export async function readLibraryBackup(
  body: ReadableStream<Uint8Array>,
  handlers: BackupHandlers,
): Promise<void> {
  let table: string | null = null;
  let started = false;
  let ended = false;

  /** Parses table headers opened on the current line and sets the active table for subsequent rows. */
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

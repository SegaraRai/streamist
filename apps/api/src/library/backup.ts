import { createHash } from "node:crypto";

import { encodeBackupRow } from "../ops/backups.ts";
import { GzipText } from "../ops/gzip-text.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import listBackupSchema from "./queries/maintenance/list-backup-schema.sql";
import { currentRevision } from "./store.ts";

/** Prefix of the tables that hold a compressed backup until it is sent. */
const PARTS = "backup:";

/** Tables that `texts.ts` derives from the others; a restored library fills them again. */
const DERIVED: ReadonlySet<string | null> = new Set(["library_texts", "library_texts_state"]);

/** Bytes in one row of such a table; a row holds at most 2 MB. */
const PART_BYTES = 1024 * 1024;

export interface LibraryBackup {
  body: ReadableStream<Uint8Array>;
  size: number;
  /** In hexadecimal. */
  sha256: string;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Exports the library database as gzipped JSON, one row per line. All rows are read in a single
 * turn, so that no write falls between two tables. The compressed file waits in the database, not
 * in memory, and is deleted once `body` is read or cancelled.
 */
export async function backup(lib: LibraryDurableObject): Promise<LibraryBackup> {
  const pitrBookmark = await lib.ctx.storage.getCurrentBookmark();
  const table = quote(PARTS + crypto.randomUUID());
  return lib.ctx.storage.transactionSync(() => {
    dropBackups(lib);
    const { parts, size, sha256 } = storeBackup(lib, table, pitrBookmark);
    return {
      body: storedParts(lib, table, parts),
      size,
      sha256,
    };
  });
}

/** Deletes backups that were not read to their end, such as when the Durable Object restarted. */
function dropBackups(lib: LibraryDurableObject): void {
  const left = lib.sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND substr(name, 1, length(?1)) = ?1",
      PARTS,
    )
    .toArray();
  for (const { name } of left) {
    lib.sql.exec(`DROP TABLE ${quote(name)}`);
  }
}

function storeBackup(lib: LibraryDurableObject, table: string, pitrBookmark: string) {
  const schema = listBackupSchema.runSync(lib.sql);
  lib.sql.exec(`CREATE TABLE ${table} (part INTEGER PRIMARY KEY, bytes BLOB NOT NULL)`);
  const hash = createHash("sha256");
  let parts = 0;
  let size = 0;
  const gzip = new GzipText((compressed) => {
    hash.update(compressed);
    size += compressed.byteLength;
    for (let start = 0; start < compressed.byteLength; start += PART_BYTES) {
      const { buffer } = compressed.slice(start, start + PART_BYTES);
      lib.sql.exec(`INSERT INTO ${table} (part, bytes) VALUES (?, ?)`, parts, buffer);
      parts += 1;
    }
  });
  const head = JSON.stringify({
    kind: "streamist.library-backup",
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    revision: currentRevision(lib),
    pitrBookmark,
    schema,
  });
  gzip.write(`${head.slice(0, -1)},"tables":[`);
  for (const [index, { name, sql }] of schema.filter(({ type }) => type === "table").entries()) {
    gzip.write(
      `${index > 0 ? "," : ""}{"name":${JSON.stringify(name)},"sql":${JSON.stringify(sql)},"rows":[`,
    );
    let first = true;
    if (DERIVED.has(name)) {
      gzip.write("]}");
      continue;
    }
    for (const row of lib.sql.exec<{ [key: string]: SqlStorageValue }>(
      `SELECT * FROM ${quote(name)}`,
    )) {
      gzip.write(`${first ? "" : ","}\n${JSON.stringify(encodeBackupRow(row))}`);
      first = false;
    }
    gzip.write("]}");
  }
  gzip.write("]}\n");
  gzip.finish();
  return {
    parts,
    size,
    sha256: hash.digest("hex"),
  };
}

/** Reads the parts one by one as they are wanted. A newer backup deletes them, which is an error here. */
function storedParts(
  lib: LibraryDurableObject,
  table: string,
  parts: number,
): ReadableStream<Uint8Array> {
  const drop = () => {
    lib.sql.exec(`DROP TABLE IF EXISTS ${table}`);
  };
  let part = 0;
  return new ReadableStream({
    // RPC carries only byte streams.
    type: "bytes",
    pull(controller) {
      const { bytes } = lib.sql
        .exec<{ bytes: ArrayBuffer }>(`SELECT bytes FROM ${table} WHERE part = ?`, part)
        .toArray()[0]!;
      controller.enqueue(new Uint8Array(bytes));
      part += 1;
      if (part === parts) {
        drop();
        controller.close();
      }
    },
    cancel: drop,
  });
}

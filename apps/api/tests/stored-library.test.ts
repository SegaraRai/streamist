import { randomUUIDv7 } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";

import type { LibraryCommand } from "@streamist/core/management";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { activeEntities } from "../src/library/entities.ts";
import { readSqlExtras } from "../src/library/public-library.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { libraryContents } from "./library-contents.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

afterEach(() => {
  vi.useRealTimers();
});

/** Loads a backup into a new library, which brings it to the current schema, at the time it was made. */
async function restore(backup: Uint8Array<ArrayBuffer>) {
  const { db, library } = await openLibrary();
  Object.assign(library.env, {
    BACKUPS: { get: async () => ({ body: new Blob([backup]).stream() }) },
  });
  const { createdAt } = data(await library.loadBackup("backup"));
  // What is in the trash, and which artists are long unused, depends on the time.
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.parse(createdAt),
  });
  const owned = activeEntities(library).find((entity) => entity.entityType !== "user");
  const owner: LibraryCaller = {
    userId: owned!.userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  return { db, library, owner };
}

type Restored = Awaited<ReturnType<typeof restore>>;

async function contentsOf({ library, owner }: Restored, only: RegExp) {
  const contents: Record<string, unknown> = {};
  for await (const [key, value] of libraryContents(library, owner)) {
    if (only.test(key)) {
      contents[key] = value;
    }
  }
  return JSON.parse(JSON.stringify(contents)) as Record<string, unknown>;
}

/** Compares with what the file holds, or writes it with `UPDATE_CONTENTS`. */
async function expectContents(restored: Restored, file: string, only = /^/u) {
  const path = new URL(`fixtures/${file}`, import.meta.url);
  const contents = await contentsOf(restored, only);
  if (process.env.UPDATE_CONTENTS) {
    await writeFile(path, `${JSON.stringify(contents, null, 2)}\n`);
  }
  expect(contents).toEqual(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * Library backup from v0.11.0 covering all entity types (tags, embedded pictures, CUE sheet, scans,
 * logs, edits, merges, reordered playlists, managed profiles, and trash). Sibling JSON files hold
 * the expected API output; update them only for intentional API output changes.
 */
const LIBRARY_34 = new Uint8Array(
  readFileSync(new URL("fixtures/library-34.json.gz", import.meta.url)),
);

it("produces identical API output for a library stored by v0.11.0", async () => {
  const restored = await restore(LIBRARY_34);
  await expectContents(restored, "library-34.contents.json");
  expect(restored.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  restored.db.close();
});

it("exposes source file digests for images and attachments in SQL queries", async () => {
  const { db, library } = await restore(LIBRARY_34);
  const files = activeEntities(library).flatMap((entity) =>
    entity.entityType === "image" || entity.entityType === "attachment" ? [entity] : [],
  );
  expect(new Set(files.map(({ entityType }) => entityType))).toEqual(
    new Set(["image", "attachment"]),
  );
  const stored = db.prepare("SELECT sha256, crc32 FROM source_files WHERE id = ?");
  const expected = files.map(({ id, sourceFileId }) => [id, { ...stored.get(sourceFileId) }]);
  expect(
    readSqlExtras(
      library,
      files.map(({ id }) => id),
    ),
  ).toEqual(Object.fromEntries(expected));
  db.close();
});

it("restores trash entries stored by an earlier release", async () => {
  const restored = await restore(LIBRARY_34);
  const { db, library, owner } = restored;
  const { entries } = data(library.trash(owner));
  expect(new Set(entries.map(({ kind }) => kind))).toEqual(
    new Set(["album", "track", "tag", "playlist", "image", "attachment"]),
  );
  for (const { id } of entries.toSorted((left, right) => (left.id < right.id ? -1 : 1))) {
    data(library.restoreTrash(owner, id));
  }
  await expectContents(restored, "library-34.restored.json", /^(?:usage|stored|profile|check)\b/u);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

it("prevents reusing entity IDs deleted under an earlier release", async () => {
  const { db, library, owner } = await restore(LIBRARY_34);
  const create = (command: LibraryCommand) =>
    data(
      library.execute(owner, {
        commandId: randomUUIDv7(),
        userId: owner.userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command,
      }),
    );
  const deletedOf = (kind: string) => {
    const { snapshot } = db.prepare("SELECT snapshot FROM trash WHERE kind = ?").get(kind) as {
      snapshot: string;
    };
    const { entities } = JSON.parse(snapshot) as { entities: { entityType: string; id: string }[] };
    return entities.find(({ entityType }) => entityType === kind)!.id;
  };
  for (const command of [
    { type: "tag.create", tagId: deletedOf("tag"), name: "Again" },
    { type: "playlist.create", playlistId: deletedOf("playlist"), title: "Again", trackIds: [] },
  ]) {
    expect(create(command as LibraryCommand)).toMatchObject({
      outcome: "rejected",
      errorCode: "already_exists",
    });
  }
  db.close();
});

const { LIBRARY_BACKUP, LIBRARY_CONTENTS } = process.env;

/**
 * Compares a real library across a change of the schema. Run it once before the change, which
 * writes LIBRARY_CONTENTS from the backup LIBRARY_BACKUP, and again after it, which compares. Both
 * files hold someone's library: keep them outside the repository.
 */
it.runIf(LIBRARY_BACKUP && LIBRARY_CONTENTS)(
  "produces identical API output for LIBRARY_BACKUP compared to LIBRARY_CONTENTS",
  async () => {
    const started = performance.now();
    const { db, library, owner } = await restore(new Uint8Array(readFileSync(LIBRARY_BACKUP!)));
    const loaded = performance.now();
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const lines = async function* () {
      for await (const [key, value] of libraryContents(library, owner)) {
        yield { key, line: `${key}\t${JSON.stringify(value)}` };
      }
    };
    let count = 0;
    const different: string[] = [];
    const comparing = existsSync(LIBRARY_CONTENTS!);
    if (comparing) {
      const known = createInterface({
        input: createReadStream(LIBRARY_CONTENTS!),
        // Text may hold line separators that are not newlines; JSON escapes only newlines.
        crlfDelay: Infinity,
      })[Symbol.asyncIterator]();
      for await (const { key, line } of lines()) {
        count += 1;
        const { value, done } = await known.next();
        if (done || value !== line) {
          different.push(done ? `${key} (new)` : key);
        }
      }
      if (!(await known.next()).done) {
        different.push("(the file holds more)");
      }
    } else {
      const file = openSync(LIBRARY_CONTENTS!, "wx");
      for await (const { line } of lines()) {
        count += 1;
        writeSync(file, `${line}\n`);
      }
      closeSync(file);
    }
    // Written past the console, whose output the test runner hides when a test passes.
    writeSync(
      process.stderr.fd,
      `${comparing ? "Compared" : "Wrote"} ${String(count)} records; loading took ${String(Math.round(loaded - started))} ms\n`,
    );
    // Only the names of what differs: the values are someone's library.
    expect(different.slice(0, 20)).toEqual([]);
    db.close();
  },
  600_000,
);

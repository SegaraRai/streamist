import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";

import type { LibraryChanges } from "@streamist/core/api";
import type { PublicLibraryEntity } from "@streamist/core/library";
import { librarySqlRows, type LibrarySqlRow } from "@streamist/core/library-sql";
import { LIMITS } from "@streamist/core/limits";
import { unpackIds } from "@streamist/core/playback";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { storeTrackAnalysis } from "../src/library/analysis.ts";
import type { LibraryDurableObject } from "../src/library/durable-object.ts";
import { requestedProfile } from "../src/library/profiles.ts";
import { readSqlExtras } from "../src/library/public-library.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { audioAnalysis, data, openLibrary } from "./library-fixtures.ts";
import { openSandbox } from "./sandbox-fixtures.ts";
import { projectedLibrary, wholeLibrary } from "./whole-library.ts";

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

/** A library with every type of entity, managed profiles and a trash; see library-upgrade.test.ts. */
async function openFixture() {
  const { db, library } = await openLibrary();
  const file = readFileSync(new URL("fixtures/library-26.json.gz", import.meta.url));
  Object.assign(library.env, {
    BACKUPS: { get: async () => ({ body: new Blob([file]).stream() }) },
  });
  data(await library.loadBackup("backup"));
  const { owner_id: userId } = db.prepare("SELECT owner_id FROM library_state").get() as {
    owner_id: string;
  };
  const owner: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const execute = (command: object) =>
    expect(
      data(
        library.execute(owner, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
  const ofType = <T extends PublicLibraryEntity["entityType"]>(type: T) =>
    wholeLibrary(library).filter(
      (entity): entity is Extract<PublicLibraryEntity, { entityType: T }> =>
        entity.entityType === type,
    );
  return {
    db,
    library,
    owner,
    execute,
    ofType,
  };
}

type Rows = Record<string, LibrarySqlRow[]>;

const sorted = (rows: Rows): Rows =>
  Object.fromEntries(
    Object.entries(rows)
      .filter(([, list]) => list.length > 0)
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([table, list]) => [
        table,
        list
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).toSorted(([left], [right]) => (left < right ? -1 : 1)),
            ),
          )
          .toSorted((left, right) => (JSON.stringify(left) < JSON.stringify(right) ? -1 : 1)),
      ]),
  );

/** Builds the expected replica rows directly from the full library. */
function expectedRows(library: LibraryDurableObject, caller: LibraryCaller): Rows {
  const entities = projectedLibrary(library, requestedProfile(library, caller));
  const extras = readSqlExtras(
    library,
    entities.map(({ id }) => id),
  );
  const rows: Rows = {};
  for (const entity of entities) {
    for (const [table, list] of Object.entries(librarySqlRows(entity, extras[entity.id]))) {
      (rows[table] ??= []).push(...list);
    }
  }
  return sorted(rows);
}

/** Simulates a native-app replica using the device sync protocol like `sync.rs`. */
function openDevice(library: LibraryDurableObject, caller: LibraryCaller) {
  const entities = new Map<string, PublicLibraryEntity>();
  let position = { copy: "", cursor: 0, revision: 0, seen: "" };
  const put = (list: readonly PublicLibraryEntity[]) => {
    for (const entity of list) {
      entities.set(entity.id, entity);
    }
  };
  return {
    entities,
    /** Returns the number of entities fetched. */
    async catchUp(libraryName = "library"): Promise<number> {
      for (let taken = 0; ;) {
        const response = await library.changes(caller, libraryName, position);
        const { data: step } = await response.json<{ data: LibraryChanges }>();
        if (step.restart) {
          entities.clear();
        }
        put(step.entities);
        taken += step.entities.length;
        for (const id of step.deleted) {
          entities.delete(id);
        }
        if (step.visible) {
          const { ids, changed } = step.visible;
          const visible = new Set(ids === null ? entities.keys() : unpackIds(ids));
          for (const id of [...entities.keys()].filter((held) => !visible.has(held))) {
            entities.delete(id);
          }
          const wanted = [...new Set([...changed, ...visible])].filter(
            (id) => changed.includes(id) || !entities.has(id),
          );
          if (wanted.length > 0) {
            const { data: answer } = await library
              .entities(caller, { ids: wanted })
              .json<{ data: { entities: PublicLibraryEntity[] } }>();
            // Omit images without renditions.
            for (const id of wanted) {
              entities.delete(id);
            }
            put(answer.entities);
            taken += answer.entities.length;
          }
        }
        position = {
          copy: step.copy,
          cursor: step.cursor,
          revision: step.more ? 0 : step.revision,
          seen: step.visible?.seen ?? position.seen,
        };
        if (!step.more) {
          return taken;
        }
      }
    },
  };
}

/** Copies for the owner and every managed profile, compared with the library on each `check`. */
function openCopies(library: LibraryDurableObject, owner: LibraryCaller) {
  const copies = data(library.profiles(owner)).profiles.map(({ id, kind }) => {
    const caller = kind === "owner" ? owner : { ...owner, profileId: id };
    return { caller, device: openDevice(library, caller), ...openSandbox(library) };
  });
  return async () => {
    for (const { caller, device, db, sandbox } of copies) {
      await device.catchUp();
      expect(device.entities).toEqual(
        new Map(
          projectedLibrary(library, requestedProfile(library, caller)).map((entity) => [
            entity.id,
            entity,
          ]),
        ),
      );
      expect(await device.catchUp()).toBe(0);

      const revision = await sandbox.catchUp({ library: "library", caller });
      expect(revision).toBe(library.revision());
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sandbox_%'",
        )
        .all() as { name: string }[];
      const held = Object.fromEntries(
        tables.map(({ name }) => [
          name,
          db.prepare(`SELECT * FROM "${name}"`).all() as LibrarySqlRow[],
        ]),
      );
      expect(sorted(held)).toEqual(expectedRows(library, caller));
    }
  };
}

it("keeps copies equal to the library through every kind of change", async () => {
  const { db, library, owner, execute, ofType } = await openFixture();
  const check = openCopies(library, owner);
  await check();

  const [album] = ofType("album");
  const [track, otherTrack] = ofType("track");
  const changes: [string, () => unknown][] = [
    [
      "a title",
      () => execute({ type: "track.update", trackId: track!.id, patch: { title: "Renamed" } }),
    ],
    [
      "track comment (omitted from public track)",
      () => execute({ type: "track.update", trackId: track!.id, patch: { comment: "Text" } }),
    ],
    [
      "track analysis (and derived album analysis)",
      () =>
        library.ctx.storage.transactionSync(() => {
          storeTrackAnalysis(library, otherTrack!.id, audioAnalysis(-20));
        }),
    ],
    [
      "source file referenced by tracks",
      () => db.exec("UPDATE source_files SET sha256 = 'ff' || substr(sha256, 3)"),
    ],
    [
      "CUE sheet referenced via track source file",
      () => db.exec("UPDATE source_files SET filename = 'other.cue' WHERE kind = 'cueSheet'"),
    ],
    [
      "source file with cleared object_key",
      () => db.exec("UPDATE source_files SET object_key = NULL WHERE kind = 'audio'"),
    ],
    [
      "renditions of audio",
      () =>
        db.exec("DELETE FROM audio_variants WHERE id IN (SELECT id FROM audio_variants LIMIT 3)"),
    ],
    [
      "deleted image renditions (hiding the image)",
      () => db.exec("DELETE FROM image_variants WHERE image_id = (SELECT id FROM images LIMIT 1)"),
    ],
    [
      "which image is the artwork",
      () => db.exec("UPDATE images SET role = NULL WHERE role = 'artwork'"),
    ],
    [
      "album tags affecting profile track visibility",
      () =>
        execute({
          type: "album.update",
          albumId: album!.id,
          patch: { tagIds: ofType("tag").map(({ id }) => id) },
        }),
    ],
    [
      "track deleted directly without updating playlists",
      () =>
        db.exec("DELETE FROM tracks WHERE id = (SELECT track_id FROM playlist_entries LIMIT 1)"),
    ],
    ["a deleted track", () => execute({ type: "track.delete", trackId: ofType("track")[0]!.id })],
    [
      "a deleted album",
      () => execute({ type: "album.delete", albumId: ofType("album").at(-1)!.id }),
    ],
    [
      "restored trash entry",
      () => {
        const [entry] = data(library.trash(owner)).entries;
        data(library.restoreTrash(owner, entry!.id));
      },
    ],
    ["a deleted tag", () => execute({ type: "tag.delete", tagId: ofType("tag")[0]!.id })],
  ];
  for (const [name, change] of changes) {
    change();
    await check().catch((error: unknown) => {
      throw new Error(`After ${name}`, { cause: error });
    });
  }
  db.close();
}, 30_000);

it(
  "syncs a managed profile's visible entities as its rules change",
  { timeout: 30_000 },
  async () => {
    const { db, library, owner, ofType } = await openFixture();
    const ids = {
      album: ofType("album").map(({ id }) => id),
      track: ofType("track").map(({ id }) => id),
      playlist: ofType("playlist").map(({ id }) => id),
      tag: ofType("tag").map(({ id }) => id),
    };
    // Add both track-level and album-level tags so multiple visibility rules overlap.
    const tag = db.prepare(
      "INSERT OR IGNORE INTO track_tags(track_id, position, tag_id) VALUES (?, 50, ?)",
    );
    ids.track.forEach((trackId, index) => tag.run(trackId, ids.tag[index % ids.tag.length]!));
    const { id: profileId } = data(
      library.createProfile(owner, { name: "Rules", defaultVisibility: "visible" }),
    );
    const check = openCopies(library, owner);

    let seed = 1;
    const below = (bound: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % bound;
    };
    for (let round = 0; round < 25; round += 1) {
      const rules = Object.entries(ids).flatMap(([subjectType, subjects]) =>
        subjects.flatMap((subjectId) =>
          below(3) === 0
            ? [{ subjectType, subjectId, effect: below(2) === 0 ? "include" : "exclude" }]
            : [],
        ),
      );
      data(library.changeProfile(profileId, { type: "replaceRules", body: { rules } }));
      data(
        library.changeProfile(profileId, {
          type: "update",
          body: { defaultVisibility: below(2) === 0 ? "visible" : "hidden" },
        }),
      );
      await check();
    }
    db.close();
  },
);

it(
  "syncs a library across multiple batches and then fetches only incremental changes",
  { timeout: 30_000 },
  async () => {
    const { db, library, owner, execute } = await openFixture();
    for (let index = 0; index < 1_200; index += 1) {
      execute({ type: "artist.create", artistId: randomUUIDv7(), name: `Artist ${String(index)}` });
    }
    const copyStep = vi.spyOn(library, "copyStep");
    const check = openCopies(library, owner);
    await check();
    const owned = () => copyStep.mock.results.filter(({ value }) => value.kind === "changes");
    expect(owned().length).toBeGreaterThan(2);

    copyStep.mockClear();
    const artistId = randomUUIDv7();
    execute({ type: "artist.create", artistId, name: "Last" });
    await check();
    expect(owned().map(({ value }) => value.entities.length)).toEqual([1]);
    db.close();
  },
);

it("triggers a full device resync when the library instance changes", async () => {
  const { db, library, owner } = await openFixture();
  const device = openDevice(library, owner);
  const all = await device.catchUp();
  expect(all).toBeGreaterThan(5);
  expect(await device.catchUp("restored")).toBe(all);
  db.close();
});

it("paginates long playlists across multiple responses with a continuation cursor", async () => {
  const { db, library, owner, execute, ofType } = await openFixture();
  const [track] = ofType("track");
  const ids = Array.from({ length: 12 }, () => randomUUIDv7());
  for (const [index, playlistId] of ids.entries()) {
    execute({
      type: "playlist.create",
      playlistId,
      title: `Long ${String(index)}`,
      trackIds: Array.from({ length: LIMITS.playlistTracks }, () => track!.id),
    });
  }
  const read = async (asked: string[]) => {
    const { data: answer } = await library
      .entities(owner, { ids: asked })
      .json<{ data: { entities: PublicLibraryEntity[]; next: string | null } }>();
    return {
      found: answer.entities.length,
      next: answer.next,
    };
  };
  expect(await read([track!.id, ...ids])).toEqual({ found: 11, next: ids[10] });
  expect(await read(ids.slice(10))).toEqual({ found: 2, next: null });

  const changes = vi.spyOn(library, "changes");
  const device = openDevice(library, owner);
  await device.catchUp();
  expect(changes.mock.calls.length).toBeGreaterThan(1);
  expect(ids.every((id) => device.entities.has(id))).toBe(true);
  db.close();
}, 30_000);

it("retries managed-profile reconciliation when the library changes concurrently", async () => {
  const { db, library, owner, execute, ofType } = await openFixture();
  const { id: profileId } = data(
    library.createProfile(owner, { name: "Busy", defaultVisibility: "visible" }),
  );
  const caller = { ...owner, profileId };
  const { db: copy, sandbox } = openSandbox(library);
  const copyEntities = library.copyEntities.bind(library);
  const [album] = ofType("album");
  let edits = 0;
  vi.spyOn(library, "copyEntities").mockImplementation((...args) => {
    const answer = copyEntities(...args);
    if (edits < 2) {
      edits += 1;
      execute({
        type: "album.update",
        albumId: album!.id,
        patch: { title: `Edit ${String(edits)}` },
      });
    }
    return answer;
  });
  expect(await sandbox.catchUp({ library: "library", caller })).toBe(library.revision());
  expect(copy.prepare("SELECT title FROM albums WHERE id = ?").get(album!.id)).toEqual({
    title: "Edit 2",
  });
  db.close();
});

it("refuses to query an incompletely synced sandbox", async () => {
  const { db, library, owner } = await openFixture();
  const { sandbox } = openSandbox(library);
  const copyStep = vi.spyOn(library, "copyStep");
  const revision = await sandbox.catchUp({ library: "library", caller: owner });
  copyStep.mockImplementationOnce(() => ({
    kind: "changes",
    entities: [],
    gone: [],
    position: { cursor: 1, revision },
    more: true,
  }));
  copyStep.mockImplementationOnce(() => {
    throw new Error("The library restarted");
  });
  await expect(sandbox.catchUp({ library: "library", caller: owner })).rejects.toThrow("restarted");
  const query = () => sandbox.query({ sql: "SELECT 1", revision });
  expect(await query()).toMatchObject({ ok: false, code: "query_unavailable" });
  await sandbox.catchUp({ library: "library", caller: owner });
  expect(await query()).toMatchObject({ ok: true });
  db.close();
});

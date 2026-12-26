import { randomUUIDv7 } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import {
  ArtistMergeCommandSchema,
  ArtistMergePreviewSchema,
  LibraryCommandReceiptSchema,
} from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";
import { pruneEntityRedirects } from "../src/library/redirects.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("previews artist merges without database writes and commits only at the reviewed revision", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let ready: Promise<void> | undefined;
    const state = {
      id: {},
      blockConcurrencyWhile(init: () => Promise<void>) {
        ready = init();
        return ready;
      },
      storage: {
        kv: {
          get: () => undefined,
        },
        getAlarm: async () => null,
        setAlarm: async () => {},
        deleteAlarm: async () => {},
        transactionSync<T>(fn: () => T): T {
          db.exec("BEGIN");
          try {
            const result = fn();
            db.exec("COMMIT");
            return result;
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        },
        sql: {
          databaseSize: 0,
          exec(sql: string, ...args: SQLInputValue[]) {
            const body = sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/u, "");
            const returnsRows =
              /^\s*(SELECT|WITH|PRAGMA)\b/iu.test(body) || /\bRETURNING\b/iu.test(body);
            if (!args.length && !returnsRows) {
              db.exec(sql);
              return Object.assign([], { toArray: () => [] });
            }
            const rows = db.prepare(sql).all(...args);
            return Object.assign(rows, { toArray: () => rows });
          },
        },
      },
    } as unknown as DurableObjectState;
    const library = new LibraryDurableObject(state, {} as Env);
    await ready;
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const sourceArtistId = randomUUIDv7();
    const targetArtistId = randomUUIDv7();
    async function apply(baseRevision: number, command: unknown) {
      const response = library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision,
        createdAt: new Date().toISOString(),
        command,
      });
      return LibraryCommandReceiptSchema.parse(data(response));
    }
    const merge = { type: "artist.merge", sourceArtistId, targetArtistId };
    const preview = (as = caller) =>
      library.previewArtistMerge(as, ArtistMergeCommandSchema.parse(merge));
    const changes = () => db.prepare("SELECT total_changes() AS n").get()?.n;
    expect(
      (await apply(0, { type: "artist.create", artistId: sourceArtistId, name: "Source" })).outcome,
    ).toBe("applied");
    expect(
      (await apply(1, { type: "artist.create", artistId: targetArtistId, name: "Target" })).outcome,
    ).toBe("applied");
    const before = changes();
    const previewed = ArtistMergePreviewSchema.parse(data(preview()));
    expect(previewed.retainedArtist.aliases).toEqual(["Source"]);
    expect(previewed.revision).toBe(2);
    expect(preview({ ...caller, userId: randomUUIDv7() })).toMatchObject({
      ok: false,
      status: 422,
    });
    expect(changes()).toBe(before);
    await apply(2, { type: "artist.update", artistId: sourceArtistId, patch: { name: "Changed" } });
    expect((await apply(previewed.revision, merge)).outcome).toBe("conflict");
    const updated = ArtistMergePreviewSchema.parse(data(preview()));
    expect(updated.retainedArtist.aliases).toEqual(["Changed"]);
    expect((await apply(updated.revision, merge)).outcome).toBe("applied");
    expect(
      db
        .prepare(
          "SELECT json_extract(payload,'$.aliases[0]') AS alias FROM entities WHERE deleted=0 AND entity_type='artist'",
        )
        .all(),
    ).toEqual([{ alias: "Changed" }]);

    // Merged artist redirects to the target, and chained merges compress to the final target.
    expect(data(library.entityRedirect(caller, "artist", sourceArtistId))).toEqual({
      targetId: targetArtistId,
    });
  } finally {
    db.close();
  }
});

it("compresses chained merge redirects and clears them when the final target is deleted", async () => {
  const opened = await openLibrary();
  try {
    const { library } = opened;
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const apply = (command: unknown) => {
      const receipt = LibraryCommandReceiptSchema.parse(
        data(
          library.execute(caller, {
            commandId: randomUUIDv7(),
            userId,
            baseRevision: library.revision(),
            createdAt: new Date().toISOString(),
            command,
          }),
        ),
      );
      expect(receipt).toMatchObject({ outcome: "applied" });
    };
    const artistA = randomUUIDv7();
    const artistB = randomUUIDv7();
    const artistC = randomUUIDv7();
    apply({ type: "artist.create", artistId: artistA, name: "A" });
    apply({ type: "artist.create", artistId: artistB, name: "B" });
    apply({ type: "artist.create", artistId: artistC, name: "C" });
    apply({ type: "artist.merge", sourceArtistId: artistA, targetArtistId: artistB });
    apply({ type: "artist.merge", sourceArtistId: artistB, targetArtistId: artistC });

    expect(data(library.entityRedirect(caller, "artist", artistA))).toEqual({ targetId: artistC });
    expect(data(library.entityRedirect(caller, "artist", artistB))).toEqual({ targetId: artistC });

    apply({ type: "artist.delete", artistId: artistC });
    expect(data(library.entityRedirect(caller, "artist", artistA))).toEqual({ targetId: null });
    expect(data(library.entityRedirect(caller, "artist", artistB))).toEqual({ targetId: null });
  } finally {
    opened.db.close();
  }
});

it("redirects merged albums, hides redirects to invisible targets on managed profiles, and prunes old entries", async () => {
  const opened = await openLibrary();
  try {
    const { library, db } = opened;
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const apply = (command: unknown) => {
      const receipt = LibraryCommandReceiptSchema.parse(
        data(
          library.execute(caller, {
            commandId: randomUUIDv7(),
            userId,
            baseRevision: library.revision(),
            createdAt: new Date().toISOString(),
            command,
          }),
        ),
      );
      expect(receipt).toMatchObject({ outcome: "applied" });
    };
    const artistId = randomUUIDv7();
    const albumA = randomUUIDv7();
    const albumB = randomUUIDv7();
    const albumC = randomUUIDv7();
    apply({ type: "artist.create", artistId, name: "Artist" });
    apply({
      type: "album.create",
      albumId: albumA,
      title: "Album A",
      credits: [{ artistId, role: "primary" }],
      releaseDate: null,
      discs: [],
    });
    apply({
      type: "album.create",
      albumId: albumB,
      title: "Album B",
      credits: [{ artistId, role: "primary" }],
      releaseDate: null,
      discs: [],
    });
    apply({
      type: "album.create",
      albumId: albumC,
      title: "Album C",
      credits: [{ artistId, role: "primary" }],
      releaseDate: null,
      discs: [],
    });
    apply({ type: "album.merge", sourceAlbumId: albumA, targetAlbumId: albumB });
    expect(data(library.entityRedirect(caller, "album", albumA))).toEqual({ targetId: albumB });

    // A managed profile that hides the target album does not receive a redirect to it.
    const createdProfile = data(
      library.createProfile(caller, {
        name: "Managed",
        defaultVisibility: "hidden",
      }),
    );
    const managedCaller: LibraryCaller = { ...caller, profileId: createdProfile.id };
    expect(data(library.entityRedirect(managedCaller, "album", albumA))).toEqual({
      targetId: null,
    });

    // Pruning keeps the newest redirects and drops older ones.
    db.prepare("UPDATE entity_redirects SET created_at = 1000 WHERE source_id = ?").run(albumA);
    // Fill the shared cap with equally old artist redirects. The next merge must evict
    // the first inserted row immediately, without waiting for maintenance.
    db.exec(`
      WITH RECURSIVE old(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM old WHERE n < 9999)
      INSERT INTO entity_redirects(entity_type, source_id, target_id, created_at)
      SELECT 'artist', 'old-' || n, 'target', 1 FROM old
    `);
    apply({ type: "album.merge", sourceAlbumId: albumC, targetAlbumId: albumB });
    expect(db.prepare("SELECT COUNT(*) AS n FROM entity_redirects").get()).toEqual({ n: 10000 });
    expect(
      db.prepare("SELECT 1 FROM entity_redirects WHERE source_id = 'old-1'").get(),
    ).toBeUndefined();
    db.prepare("UPDATE entity_redirects SET created_at = 2000 WHERE source_id = ?").run(albumC);
    pruneEntityRedirects(library, 1);
    expect(data(library.entityRedirect(caller, "album", albumA))).toEqual({ targetId: null });
    expect(data(library.entityRedirect(caller, "album", albumC))).toEqual({ targetId: albumB });
  } finally {
    opened.db.close();
  }
});

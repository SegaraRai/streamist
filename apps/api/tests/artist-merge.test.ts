import { randomUUIDv7 } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { ArtistMergePreviewSchema, LibraryCommandReceiptSchema } from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data } from "./library-fixtures.ts";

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
    const preview = (as = caller) => library.previewArtistMerge(as, sourceArtistId, targetArtistId);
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
  } finally {
    db.close();
  }
});

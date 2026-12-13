import { randomUUIDv7 } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { ArtistMergePreviewSchema, LibraryCommandReceiptSchema } from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";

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
      blockConcurrencyWhile(init: () => Promise<void>) {
        ready = init();
        return ready;
      },
      storage: {
        deleteAlarm: async () => {},
        transactionSync(fn: () => void) {
          db.exec("BEGIN");
          try {
            fn();
            db.exec("COMMIT");
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        },
        sql: {
          exec(sql: string, ...args: SQLInputValue[]) {
            if (!args.length && !/^\s*(SELECT|WITH|PRAGMA)/iu.test(sql)) {
              db.exec(sql);
              return [];
            }
            return db.prepare(sql).all(...args);
          },
        },
      },
    } as unknown as DurableObjectState;
    const library = new LibraryDurableObject(state, {} as Env);
    await ready;
    const userId = randomUUIDv7();
    const sourceArtistId = randomUUIDv7();
    const targetArtistId = randomUUIDv7();
    async function apply(baseRevision: number, command: unknown) {
      const response = await library.fetch(
        new Request("https://library.internal/commands?userId=" + userId, {
          method: "POST",
          body: JSON.stringify({
            commandId: randomUUIDv7(),
            userId,
            baseRevision,
            createdAt: new Date().toISOString(),
            command,
          }),
        }),
      );
      return LibraryCommandReceiptSchema.parse((await response.json<{ data: unknown }>()).data);
    }
    const merge = { type: "artist.merge", sourceArtistId, targetArtistId };
    const url =
      "https://library.internal/artist-merge-preview?" +
      new URLSearchParams({ userId, sourceArtistId, targetArtistId });
    const changes = () => db.prepare("SELECT total_changes() AS n").get()?.n;
    expect(
      (await apply(0, { type: "artist.create", artistId: sourceArtistId, name: "Source" })).outcome,
    ).toBe("applied");
    expect(
      (await apply(1, { type: "artist.create", artistId: targetArtistId, name: "Target" })).outcome,
    ).toBe("applied");
    const before = changes();
    const preview = ArtistMergePreviewSchema.parse(
      await (await library.fetch(new Request(url))).json(),
    );
    expect(preview.retainedArtist.aliases).toEqual(["Source"]);
    expect(preview.revision).toBe(2);
    expect((await library.fetch(new Request(url.replace(userId, randomUUIDv7())))).status).toBe(
      422,
    );
    expect(changes()).toBe(before);
    await apply(2, { type: "artist.update", artistId: sourceArtistId, patch: { name: "Changed" } });
    expect((await apply(preview.revision, merge)).outcome).toBe("conflict");
    const updated = ArtistMergePreviewSchema.parse(
      await (await library.fetch(new Request(url))).json(),
    );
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

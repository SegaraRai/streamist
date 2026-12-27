import { randomUUIDv7 } from "node:crypto";

import { PullChangesResponseSchema } from "@streamist/core/api";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { SYNC_DELTA_LIMIT } from "../src/sync/sync-history.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("prunes sync history older than the delta limit on library startup", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const artistId = randomUUIDv7();
    const apply = (command: unknown) =>
      LibraryCommandReceiptSchema.parse(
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
    const pull = (target: LibraryDurableObject, after: number) => {
      const response = PullChangesResponseSchema.parse(
        target.sync(caller, {
          after,
          limit: SYNC_DELTA_LIMIT,
        }),
      );
      if (!response.ok) {
        throw new Error(response.error.message);
      }
      return response.data;
    };
    expect(apply({ type: "artist.create", artistId, name: "Artist" }).outcome).toBe("applied");
    for (let index = 1; index < SYNC_DELTA_LIMIT + 5; index += 1) {
      apply({ type: "artist.update", artistId, patch: { name: `Artist ${String(index)}` } });
    }
    const revision = library.revision();
    expect(revision).toBe(SYNC_DELTA_LIMIT + 5);
    db.prepare("UPDATE mutation_receipts SET created_at = 0 WHERE rowid <= 3").run();
    db.prepare("INSERT INTO import_batches VALUES ('old', 1, 1, 0), ('new', 2, 1, ?)").run(
      Date.now(),
    );

    const restarted = new LibraryDurableObject(library.ctx, {} as Env);
    expect(
      db.prepare("SELECT MIN(revision) AS first, COUNT(*) AS count FROM sync_events").get(),
    ).toEqual({ first: 6, count: SYNC_DELTA_LIMIT });
    expect(db.prepare("SELECT COUNT(*) AS count FROM mutation_receipts").get()).toEqual({
      count: SYNC_DELTA_LIMIT + 2,
    });
    expect(db.prepare("SELECT batch_id FROM import_batches").all()).toEqual([{ batch_id: "new" }]);

    // The oldest client a delta can serve still gets one; anyone behind it gets a snapshot.
    expect(pull(restarted, revision - SYNC_DELTA_LIMIT).mode).toBe("delta");
    const behind = pull(restarted, revision - SYNC_DELTA_LIMIT - 1);
    expect(behind.mode).toBe("snapshot");
    expect(behind.entities).toMatchObject([
      { id: artistId, name: `Artist ${String(SYNC_DELTA_LIMIT + 4)}` },
    ]);
  } finally {
    db.close();
  }
});

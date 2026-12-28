import { randomUUIDv7 } from "node:crypto";

import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";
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

it("forgets old receipts when the library starts", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    for (let index = 0; index < 5; index += 1) {
      const receipt = library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: { type: "artist.create", artistId: randomUUIDv7(), name: "Artist" },
      });
      expect(data(receipt)).toMatchObject({ outcome: "applied" });
    }
    db.prepare("UPDATE mutation_receipts SET created_at = 0 WHERE rowid <= 3").run();
    db.prepare("INSERT INTO import_batches VALUES ('old', 1, 1, 0), ('new', 2, 1, ?)").run(
      Date.now(),
    );

    const restarted = new LibraryDurableObject(library.ctx, {} as Env);
    expect(restarted.revision()).toBe(5);
    expect(db.prepare("SELECT COUNT(*) AS count FROM mutation_receipts").get()).toEqual({
      count: 2,
    });
    expect(db.prepare("SELECT batch_id FROM import_batches").all()).toEqual([{ batch_id: "new" }]);
  } finally {
    db.close();
  }
});

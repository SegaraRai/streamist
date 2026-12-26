import { randomUUIDv7 } from "node:crypto";

import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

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

it("refuses to create an entity with the ID of a deleted one", async () => {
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
    const artistId = randomUUIDv7();
    expect(apply({ type: "artist.create", artistId, name: "First" })).toMatchObject({
      outcome: "applied",
    });
    expect(apply({ type: "artist.delete", artistId })).toMatchObject({ outcome: "applied" });

    expect(apply({ type: "artist.create", artistId, name: "Second" })).toMatchObject({
      outcome: "rejected",
      errorCode: "already_exists",
    });
  } finally {
    opened.db.close();
  }
});

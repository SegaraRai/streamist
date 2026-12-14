import { randomUUIDv7 } from "node:crypto";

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

it("records uploaded files and matches ingest artists by name", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const sourceId = randomUUIDv7();
    const file = (sourceFileId: string) => ({
      sourceId,
      sourceFileId,
      kind: "audio" as const,
      filename: "take.flac",
      mediaType: "audio/flac",
      byteSize: 4,
      sha256: "a".repeat(64),
      objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
      cueBinding: null,
    });
    const first = randomUUIDv7();
    expect(library.storeUploadedFile(caller, file(first))).toEqual({ ok: true, data: null });
    const sourceCreatedAt = () =>
      db
        .prepare(
          "SELECT json_extract(payload, '$.createdAt') AS createdAt FROM entities WHERE entity_type = 'source'",
        )
        .get()?.createdAt;
    const createdAt = sourceCreatedAt();
    expect(library.storeUploadedFile(caller, file(randomUUIDv7()))).toEqual({
      ok: true,
      data: null,
    });
    // A second file joins the source without renaming when it began.
    expect(sourceCreatedAt()).toBe(createdAt);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM entities WHERE entity_type = 'sourceFile'").get()?.n,
    ).toBe(2);

    const artistId = randomUUIDv7();
    data(
      library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: { type: "artist.create", artistId, name: "Björk" },
      }),
    );
    const planned = data(
      library.planIngestArtists({
        targetAlbumId: null,
        artistNames: ["  BJÖRK ", "Guest"],
        albumPerformer: null,
      }),
    );
    expect(planned.primaryArtistId).toBe(artistId);
    expect(planned.artists).toEqual([
      { name: "  BJÖRK ", id: artistId },
      { name: "Guest", id: expect.not.stringMatching(artistId) },
    ]);
    expect(
      library.planIngestArtists({
        targetAlbumId: randomUUIDv7(),
        artistNames: ["Guest"],
        albumPerformer: null,
      }),
    ).toMatchObject({ ok: false, status: 404 });
  } finally {
    db.close();
  }
});

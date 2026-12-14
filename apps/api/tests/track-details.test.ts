import { randomUUIDv7 } from "node:crypto";

import {
  LibraryCommandReceiptSchema,
  PullChangesResponseSchema,
  TrackDetailsResponseSchema,
} from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import { createTrack, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("serves lyrics and comments per track instead of in the snapshot", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const origin = "https://library.internal";
    let revision = 0;
    async function apply(command: unknown) {
      const response = await library.fetch(
        new Request(`${origin}/commands?userId=${userId}`, {
          method: "POST",
          body: JSON.stringify({
            commandId: randomUUIDv7(),
            userId,
            baseRevision: revision,
            createdAt: new Date().toISOString(),
            command,
          }),
        }),
      );
      const receipt = LibraryCommandReceiptSchema.parse(
        (await response.json<{ data: unknown }>()).data,
      );
      revision = receipt.revision;
      expect(receipt).toMatchObject({ outcome: "applied" });
    }

    const artistId = randomUUIDv7();
    const albumId = randomUUIDv7();
    const trackId = randomUUIDv7();
    await apply({ type: "artist.create", artistId, name: "Artist" });
    await apply({
      type: "album.create",
      albumId,
      title: "Album",
      credits: [{ artistId, role: "primary" }],
    });
    revision = createTrack(library, {
      userId,
      revision,
      track: { id: trackId, albumId, artistId },
    });
    await apply({
      type: "track.update",
      trackId,
      patch: { comment: "Live take", lyrics: "First line\nSecond line" },
    });

    const snapshot = PullChangesResponseSchema.parse(
      await (await library.fetch(new Request(`${origin}/sync?after=0&userId=${userId}`))).json(),
    );
    if (!snapshot.ok) {
      throw new Error(snapshot.error.message);
    }
    const track = snapshot.data.entities.find((entity) => entity.id === trackId);
    expect(track).toBeDefined();
    expect(track).not.toHaveProperty("lyrics");
    expect(track).not.toHaveProperty("comment");
    expect(track).not.toHaveProperty("sourceTags");

    const details = TrackDetailsResponseSchema.parse(
      await (
        await library.fetch(new Request(`${origin}/tracks/${trackId}/details?userId=${userId}`))
      ).json(),
    );
    expect(details).toMatchObject({
      ok: true,
      data: { id: trackId, comment: "Live take", lyrics: "First line\nSecond line" },
    });

    const missing = await library.fetch(
      new Request(`${origin}/tracks/${randomUUIDv7()}/details?userId=${userId}`),
    );
    expect(missing.status).toBe(404);
  } finally {
    db.close();
  }
});

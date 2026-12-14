import { randomUUIDv7 } from "node:crypto";

import {
  LibraryCommandReceiptSchema,
  PullChangesResponseSchema,
  type PublicLibraryEntity,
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

it("keeps repeated tracks as separate playlist entries through reorder, removal and deletion", async () => {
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
    async function entries() {
      const response = await library.fetch(new Request(`${origin}/sync?after=0&userId=${userId}`));
      const result = PullChangesResponseSchema.parse(await response.json());
      if (!result.ok) {
        throw new Error(result.error.message);
      }
      const playlist = result.data.entities.find(
        (entity): entity is Extract<PublicLibraryEntity, { entityType: "playlist" }> =>
          entity.entityType === "playlist",
      );
      return playlist?.entries ?? [];
    }

    const artistId = randomUUIDv7();
    const albumId = randomUUIDv7();
    const playlistId = randomUUIDv7();
    const [a, b] = [randomUUIDv7(), randomUUIDv7()];
    await apply({ type: "artist.create", artistId, name: "Artist" });
    await apply({
      type: "album.create",
      albumId,
      title: "Album",
      credits: [{ artistId, role: "primary" }],
    });
    for (const id of [a, b]) {
      revision = createTrack(library, { userId, revision, track: { id, albumId, artistId } });
    }

    await apply({ type: "playlist.create", playlistId, title: "Mix", trackIds: [a, b] });
    await apply({ type: "playlist.tracks.add", playlistId, trackIds: [a] });
    const [first, second, repeat] = await entries();
    expect([first?.trackId, second?.trackId, repeat?.trackId]).toEqual([a, b, a]);
    expect(new Set([first?.id, second?.id, repeat?.id]).size).toBe(3);

    await apply({
      type: "playlist.entries.reorder",
      playlistId,
      entryId: repeat!.id,
      afterId: first!.id,
    });
    expect((await entries()).map(({ id }) => id)).toEqual([first!.id, repeat!.id, second!.id]);

    await apply({ type: "playlist.entries.remove", playlistId, entryIds: [first!.id] });
    expect(await entries()).toEqual([repeat, second]);

    await apply({ type: "track.delete", trackId: a });
    expect(await entries()).toEqual([second]);
  } finally {
    db.close();
  }
});

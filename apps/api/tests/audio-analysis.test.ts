import { randomUUIDv7 } from "node:crypto";

import { PullChangesResponseSchema } from "@streamist/core/api";
import type { PublicLibraryEntity } from "@streamist/core/library";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { TrackAnalysisResponseSchema } from "@streamist/core/media";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import {
  audioAnalysis,
  createTrack,
  data,
  openLibrary,
  storeAudioFile,
} from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

const byId = (entities: readonly PublicLibraryEntity[], id: string) =>
  entities.find((entity) => entity.id === id);

it("projects track analysis and measures albums as one programme across moves", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    let revision = 0;
    async function apply(command: unknown) {
      const response = library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: revision,
        createdAt: new Date().toISOString(),
        command,
      });
      const receipt = LibraryCommandReceiptSchema.parse(data(response));
      expect(receipt.outcome).toBe("applied");
      revision = receipt.revision;
    }
    async function putTrack(trackId: string, albumId: string) {
      const now = new Date().toISOString();
      const response = library.pushMutations(caller, {
        mutations: [
          {
            mutationId: randomUUIDv7(),
            deviceId: randomUUIDv7(),
            userId,
            baseRevision: revision,
            createdAt: now,
            operation: {
              type: "put",
              entityType: "track",
              entityId: trackId,
              value: {
                entityType: "track",
                id: trackId,
                userId,
                title: trackId,
                albumId,
                credits: [{ artistId, role: "primary" }],
                sourceFileId: storeAudioFile(library, { userId, revision }),
                trackNumber: 1,
                durationMs: 1_000,
                revision: 0,
                createdAt: now,
                updatedAt: now,
              },
            },
          },
        ],
      });
      revision = data(response).revision;
    }
    async function pull(after: number) {
      const response = library.sync(caller, {
        after,
      });
      const parsed = PullChangesResponseSchema.parse(response);
      if (!parsed.ok) {
        throw new Error(parsed.error.message);
      }
      return parsed.data;
    }

    const artistId = randomUUIDv7();
    const [firstAlbum, secondAlbum] = [randomUUIDv7(), randomUUIDv7()];
    const [loud, quiet] = [randomUUIDv7(), randomUUIDv7()];
    await apply({ type: "artist.create", artistId, name: "Artist" });
    for (const albumId of [firstAlbum, secondAlbum]) {
      await apply({
        type: "album.create",
        albumId,
        title: albumId,
        credits: [{ artistId, role: "primary" }],
      });
    }
    // A track cannot exist without its analysis.
    const unanalysed = randomUUIDv7();
    const before = revision;
    await putTrack(unanalysed, firstAlbum);
    expect(revision).toBe(before);
    expect((await pull(0)).entities.some((entity) => entity.id === unanalysed)).toBe(false);

    for (const [id, analysis] of [
      [loud, audioAnalysis(-8, 1_800, 0.4)],
      [quiet, audioAnalysis(-25, 1_800, -6.1)],
    ] as const) {
      revision = createTrack(library, {
        userId,
        revision,
        track: { id, albumId: firstAlbum, artistId },
        analysis,
      });
    }

    const full = await pull(0);
    expect(byId(full.entities, loud)).toMatchObject({
      analysis: {
        integratedLufs: -8,
        truePeakDbtp: 0.4,
        audibleStartMs: 120,
        mono: false,
      },
    });
    // The quiet track sits 17 LU down, below the relative gate of the pair.
    expect(byId(full.entities, firstAlbum)).toMatchObject({
      analysis: { integratedLufs: -7.95, truePeakDbtp: 0.4, trackCount: 2 },
    });
    expect(byId(full.entities, secondAlbum)).toMatchObject({
      analysis: { integratedLufs: null, truePeakDbtp: null, trackCount: 0 },
    });

    const beforeMove = revision;
    await putTrack(quiet, secondAlbum);
    const delta = await pull(beforeMove);
    expect(delta.mode).toBe("delta");
    expect(byId(delta.entities, firstAlbum)).toMatchObject({
      analysis: { integratedLufs: -7.95, truePeakDbtp: 0.4, trackCount: 1 },
    });
    expect(byId(delta.entities, secondAlbum)).toMatchObject({
      analysis: { integratedLufs: -24.95, truePeakDbtp: -6.1, trackCount: 1 },
    });

    const detail = library.trackAnalysis(caller, quiet);
    expect(detail.ok).toBe(true);
    const body = TrackAnalysisResponseSchema.parse(data(detail));
    expect(body.analysis.signal.pcmSha256).toBe("a".repeat(64));
    expect(body.analysis.waveform.points).toBe(2);
    const missing = library.trackAnalysis(caller, randomUUIDv7());
    expect(missing).toMatchObject({ ok: false, status: 404 });
  } finally {
    db.close();
  }
});

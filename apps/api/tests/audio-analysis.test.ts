import { randomUUIDv7 } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import {
  LibraryCommandReceiptSchema,
  PullChangesResponseSchema,
  TrackAnalysisResponseSchema,
  type PublicLibraryEntity,
} from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";
import { audioAnalysis, createTrack } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

async function openLibrary() {
  const db = new DatabaseSync(":memory:");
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
  return { db, library };
}

const byId = (entities: readonly PublicLibraryEntity[], id: string) =>
  entities.find((entity) => entity.id === id);

it("projects track analysis and measures albums as one programme across moves", async () => {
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
      expect(receipt.outcome).toBe("applied");
      revision = receipt.revision;
    }
    async function putTrack(trackId: string, albumId: string) {
      const now = new Date().toISOString();
      const response = await library.fetch(
        new Request(`${origin}/mutations?userId=${userId}`, {
          method: "POST",
          body: JSON.stringify({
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
                    primaryArtistId: artistId,
                    sourceFileId: randomUUIDv7(),
                    trackNumber: 1,
                    durationMs: 1_000,
                    revision: 0,
                    createdAt: now,
                    updatedAt: now,
                  },
                },
              },
            ],
          }),
        }),
      );
      revision = (await response.json<{ data: { revision: number } }>()).data.revision;
    }
    async function pull(after: number) {
      const response = await library.fetch(
        new Request(`${origin}/sync?after=${after}&userId=${userId}`),
      );
      const parsed = PullChangesResponseSchema.parse(await response.json());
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
        track: { id, albumId: firstAlbum, primaryArtistId: artistId },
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

    const detail = await library.fetch(
      new Request(`${origin}/tracks/${quiet}/analysis?userId=${userId}`),
    );
    expect(detail.status).toBe(200);
    const body = TrackAnalysisResponseSchema.parse((await detail.json<{ data: unknown }>()).data);
    expect(body.analysis.signal.pcmSha256).toBe("a".repeat(64));
    expect(body.analysis.waveform.points).toBe(2);
    const missing = await library.fetch(
      new Request(`${origin}/tracks/${randomUUIDv7()}/analysis?userId=${userId}`),
    );
    expect(missing.status).toBe(404);
  } finally {
    db.close();
  }
});

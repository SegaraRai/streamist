import { randomUUIDv7 } from "node:crypto";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

import {
  EntitySchema,
  OfflineMutationEnvelopeSchema,
  type MutationReceipt,
} from "@streamist/core/library";
import type { AudioAnalysis } from "@streamist/core/media";

import type { Env } from "../src/env.ts";
import { storeTrackAnalysis } from "../src/library/analysis.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";
import { libraryEntity } from "../src/library/entities.ts";
import { persistEntity } from "../src/library/entity-writes.ts";
import type { LibraryFailure } from "../src/library/result.ts";
import { applyMutationInTransaction } from "../src/library/sync.ts";

/**
 * SQLite limits enforced in Durable Objects (from workerd's `sqlite-policy.h`). Standard SQLite
 * allows much higher limits, which could let invalid queries pass in tests.
 */
export const DURABLE_OBJECT_LIMITS = {
  sqlLength: 100_000,
  column: 100,
  exprDepth: 100,
  compoundSelect: 5,
  functionArg: 127,
  likePatternLength: 50,
  variableNumber: 100,
  triggerDepth: 10,
};

/** The data of a library result, failing the test when the library refused. */
export function data<R extends { ok: true; data: unknown } | LibraryFailure>(
  result: R,
): Extract<R, { ok: true }>["data"] {
  if (!result.ok) {
    throw new Error(`${String(result.status)} ${result.message}`);
  }
  return (result as Extract<R, { ok: true }>).data;
}

/** A library Durable Object over in-memory SQLite. Tests mock `cloudflare:workers` first. */
export async function openLibrary(
  options: {
    env?: Partial<Env>;
    name?: string;
  } = {},
) {
  const db = new DatabaseSync(":memory:", {
    limits: DURABLE_OBJECT_LIMITS,
  });
  // Durable Objects keep prepared statements too. Preparing took half the time of the tests that
  // read a library many times.
  const statements = new Map<string, StatementSync>();
  const prepared = (sql: string) => {
    const statement = statements.get(sql) ?? db.prepare(sql);
    statements.set(sql, statement);
    return statement;
  };
  const kv = new Map<string, unknown>();
  let ready: Promise<void> | undefined;
  let depth = 0;
  const state = {
    id: {
      name: options.name,
    },
    blockConcurrencyWhile(init: () => Promise<void>) {
      ready = init();
      return ready;
    },
    // Background work, such as scheduling object deletion, is not awaited by these tests.
    waitUntil() {},
    storage: {
      kv: {
        get: (key: string) => kv.get(key),
        put: (key: string, value: unknown) => void kv.set(key, value),
        delete: (key: string) => kv.delete(key),
      },
      deleteAlarm: async () => {},
      getAlarm: async () => null,
      setAlarm: async () => {},
      transactionSync<T>(fn: () => T): T {
        // Savepoints nest, as the transactions of a Durable Object do.
        const savepoint = `transaction_${String(depth++)}`;
        db.exec(`SAVEPOINT ${savepoint}`);
        try {
          const result = fn();
          db.exec(`RELEASE ${savepoint}`);
          return result;
        } catch (error) {
          db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
          throw error;
        } finally {
          depth -= 1;
        }
      },
      sql: {
        databaseSize: 0,
        exec(sql: string, ...args: SQLInputValue[]) {
          const body = sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/u, "");
          const reads = /^\s*(SELECT|WITH|PRAGMA)\b/iu.test(body);
          const returnsRows = reads || /\bRETURNING\b/iu.test(body);
          if (!args.length && !returnsRows) {
            db.exec(sql);
            return Object.assign([], {
              rowsWritten: 0,
              toArray: () => [],
            });
          }
          const rows = prepared(sql).all(...args);
          const rowsWritten = reads ? 0 : Number(prepared("SELECT changes() AS n").get()!.n);
          return Object.assign(rows, {
            rowsWritten,
            toArray: () => rows,
          });
        },
      },
    },
  } as unknown as DurableObjectState;
  // Unless a test brings its own, the bucket holds every object the library names.
  const env = {
    MEDIA: listedBucket(() => libraryObjectKeys(db)),
    ...options.env,
  } as unknown as Env;
  const library = new LibraryDurableObject(state, env);
  await ready;
  return { db, library };
}

const bin = (lufs: number) => Math.floor((lufs + 70) * 10);

/** An analysis whose gating blocks all sit at `lufs`. */
export function audioAnalysis(lufs = -14, blocks = 1_800, truePeakDbtp = -1): AudioAnalysis {
  return {
    algorithm: "streamist-audio-analysis/1",
    loudness: {
      integratedLufs: lufs,
      truePeakDbtp,
      loudnessRangeLu: 4.5,
      maxMomentaryLufs: lufs + 3,
      maxShortTermLufs: lufs + 2,
      histogram: [[bin(lufs), blocks]],
    },
    silence: {
      audibleStartMs: 120,
      audibleEndMs: 180_000,
      gaps: [],
    },
    waveform: {
      points: 2,
      peak: "gP8=",
      rms: "QIA=",
    },
    signal: {
      mono: false,
      sampleRate: 44_100,
      channels: 2,
      pcmSha256: "a".repeat(64),
      samplePeakDbfs: truePeakDbtp - 0.4,
      clippedSamples: 0,
      clipEvents: 0,
    },
  };
}

/**
 * Stores an audio file for a track to come from and returns its ID. It is no change of its own, so
 * that a test counts only those it makes. With `cueSheetFileId`, that sheet cuts the file into
 * tracks, and is stored in the same source if it is not there yet.
 */
export function storeAudioFile(
  library: LibraryDurableObject,
  {
    userId,
    revision,
    cueSheetFileId = null,
  }: { userId: string; revision: number; cueSheetFileId?: string | null },
): string {
  const sheet = cueSheetFileId && libraryEntity(library, "sourceFile", cueSheetFileId);
  const sourceId = sheet ? sheet.sourceId : randomUUIDv7();
  const id = randomUUIDv7();
  const now = new Date().toISOString();
  const record = { userId, revision, createdAt: now, updatedAt: now };
  const file = (kind: "audio" | "cueSheet") => ({
    entityType: "sourceFile",
    sourceId,
    kind,
    filename: kind === "audio" ? "track.flac" : "album.cue",
    mediaType: kind === "audio" ? "audio/flac" : "application/x-cue",
    byteSize: 0,
    ...record,
  });
  library.ctx.storage.transactionSync(() => {
    for (const entity of [
      ...(sheet ? [] : [{ entityType: "source", id: sourceId, kind: "upload", ...record }]),
      ...(cueSheetFileId && !sheet ? [{ id: cueSheetFileId, ...file("cueSheet") }] : []),
      { id, cueSheetFileId, ...file("audio") },
    ]) {
      persistEntity(library, EntitySchema.parse(entity), revision, Date.now());
    }
  });
  return id;
}

/**
 * Create a track the way ingest does: its analysis first, then the track, in one transaction.
 * Returns the library revision after the track.
 */
export function createTrack(
  library: LibraryDurableObject,
  {
    userId,
    revision,
    track,
    analysis = audioAnalysis(),
  }: {
    userId: string;
    revision: number;
    track: {
      id: string;
      albumId: string;
      artistId: string;
      title?: string;
      tagIds?: string[];
      cueSheetFileId?: string;
    };
    analysis?: AudioAnalysis;
  },
): number {
  const now = new Date().toISOString();
  let receipt: MutationReceipt | undefined;
  const sourceFileId = storeAudioFile(library, {
    userId,
    revision,
    cueSheetFileId: track.cueSheetFileId ?? null,
  });
  library.ctx.storage.transactionSync(() => {
    storeTrackAnalysis(library, track.id, analysis);
    receipt = applyMutationInTransaction(
      library,
      OfflineMutationEnvelopeSchema.parse({
        mutationId: randomUUIDv7(),
        deviceId: randomUUIDv7(),
        userId,
        baseRevision: revision,
        createdAt: now,
        operation: {
          type: "put",
          entityType: "track",
          entityId: track.id,
          value: {
            entityType: "track",
            userId,
            title: track.title ?? track.id,
            sourceFileId,
            trackNumber: 1,
            durationMs: 1_000,
            revision: 0,
            createdAt: now,
            updatedAt: now,
            id: track.id,
            albumId: track.albumId,
            credits: [{ artistId: track.artistId, role: "primary" }],
            ...(track.tagIds && { tagIds: track.tagIds }),
          },
        },
      }),
      userId,
    ) as MutationReceipt;
  });
  if (receipt?.outcome !== "applied") {
    throw new Error(`Track ${track.id} was not created: ${receipt?.errorCode}`);
  }
  return receipt.revision;
}

/**
 * A bucket that lists `keys()`. Pages hold a hundred keys rather than R2's thousand, so that a
 * test of a small library still reads more than one.
 */
export function listedBucket(keys: () => Iterable<string>) {
  return {
    async head(key: string) {
      return [...keys()].includes(key) ? { key, size: 1 } : null;
    },
    async list({
      prefix = "",
      cursor,
      limit = 1_000,
    }: { prefix?: string; cursor?: string; limit?: number } = {}) {
      const all = [...keys()].filter((key) => key.startsWith(prefix)).toSorted();
      const start = cursor ? Number(cursor) : 0;
      const page = all.slice(start, start + Math.min(limit, 100));
      const next = start + page.length;
      return {
        objects: page.map((key) => ({ key })),
        truncated: next < all.length,
        cursor: String(next),
      };
    },
  };
}

/** Every object the library's rows name: what its bucket holds when nothing is missing. */
export function libraryObjectKeys(db: DatabaseSync): string[] {
  return (
    db
      .prepare(
        `SELECT object_key FROM source_files WHERE object_key IS NOT NULL
         UNION SELECT object_key FROM audio_variants
         UNION SELECT object_key FROM image_variants
         UNION SELECT object_key FROM trash_objects
         UNION SELECT object_key FROM artifacts WHERE object_key IS NOT NULL`,
      )
      .all() as { object_key: string }[]
  ).map((row) => row.object_key);
}

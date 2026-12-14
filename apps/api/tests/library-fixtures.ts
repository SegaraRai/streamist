import { randomUUIDv7 } from "node:crypto";

import {
  OfflineMutationEnvelopeSchema,
  type AudioAnalysis,
  type MutationReceipt,
} from "@streamist/core";

import { storeTrackAnalysis } from "../src/library/analysis.ts";
import type { LibraryDurableObject } from "../src/library/durable-object.ts";
import { applyMutationInTransaction } from "../src/library/sync.ts";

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
      primaryArtistId: string;
      tagIds?: string[];
    };
    analysis?: AudioAnalysis;
  },
): number {
  const now = new Date().toISOString();
  let receipt: MutationReceipt | undefined;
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
            title: track.id,
            sourceFileId: randomUUIDv7(),
            trackNumber: 1,
            durationMs: 1_000,
            revision: 0,
            createdAt: now,
            updatedAt: now,
            ...track,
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

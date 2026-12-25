import { z } from "zod";

import { Sha256Schema } from "../primitives.ts";

// Mirrors crates/media/src/audio/analysis: gating blocks above -70 LUFS in 0.1 LU bins.
export const LOUDNESS_HISTOGRAM_FLOOR = -70;
export const LOUDNESS_HISTOGRAM_STEP = 0.1;
export const LOUDNESS_HISTOGRAM_BINS = 750;

// Mirrors crates/media/src/audio/analysis/spectrum.rs: linear bins from 0 Hz to Nyquist.
export const SPECTRUM_FLOOR_DB = -120;
export const SPECTRUM_CEIL_DB = 0;

// Mirrors the same: how many gaps and points it reports at most.
export const MAX_SILENCE_GAPS = 32;
export const MAX_WAVEFORM_POINTS = 1_024;

export const CURRENT_AUDIO_ANALYSIS_ALGORITHM = "streamist-audio-analysis/2";

export const AudioSpectrumSchema = z.object({
  bins: z.int().positive().max(256),
  nyquistHz: z.int().nonnegative().max(768_000),
  // One byte per bin, linear dBFS: 0 = <= -120 dBFS, 255 = 0 dBFS.
  mean: z.base64().max(352),
  p95: z.base64().max(352),
  effectiveCutoffHz: z.int().nonnegative().nullable(),
  rolloff99Hz: z.int().nonnegative().nullable(),
  shelfDropDb: z.number().nonnegative().nullable(),
});

const Level = z.number().nullable();

export const LoudnessHistogramSchema = z
  .array(
    z.tuple([
      z
        .int()
        .nonnegative()
        .max(LOUDNESS_HISTOGRAM_BINS - 1),
      z.int().positive().max(0xffff_ffff),
    ]),
  )
  .max(LOUDNESS_HISTOGRAM_BINS)
  .refine(
    (histogram) => histogram.every(([bin], index) => index === 0 || bin > histogram[index - 1]![0]),
    "Histogram bins must ascend",
  );

export const AudioAnalysisSchema = z.object({
  algorithm: z.string().min(1).max(128),
  loudness: z.object({
    integratedLufs: Level,
    truePeakDbtp: Level,
    loudnessRangeLu: Level,
    maxMomentaryLufs: Level,
    maxShortTermLufs: Level,
    histogram: LoudnessHistogramSchema,
  }),
  silence: z.object({
    audibleStartMs: z.int().nonnegative().nullable(),
    audibleEndMs: z.int().nonnegative().nullable(),
    gaps: z
      .array(
        z.object({
          startMs: z.int().nonnegative(),
          endMs: z.int().nonnegative(),
        }),
      )
      .max(MAX_SILENCE_GAPS),
  }),
  waveform: z.object({
    points: z.int().nonnegative().max(MAX_WAVEFORM_POINTS),
    // One byte per point, linear, 255 at full scale.
    peak: z.base64().max(1_368),
    rms: z.base64().max(1_368),
  }),
  signal: z.object({
    mono: z.boolean(),
    sampleRate: z.int().positive().max(1_536_000),
    channels: z.int().positive().max(255),
    pcmSha256: Sha256Schema,
    samplePeakDbfs: Level,
    clippedSamples: z.int().nonnegative(),
    clipEvents: z.int().nonnegative(),
    effectiveBitDepth: z.int().positive().max(32).nullable().optional(),
    stereoCorrelation: z.number().min(-1).max(1).nullable().optional(),
  }),
  spectrum: AudioSpectrumSchema.optional(),
});

/** The part of a track's analysis that travels with the library snapshot. */
export const TrackAnalysisSummarySchema = z.object({
  algorithm: z.string().min(1).max(128),
  integratedLufs: Level,
  truePeakDbtp: Level,
  loudnessRangeLu: Level,
  audibleStartMs: z.int().nonnegative().nullable(),
  audibleEndMs: z.int().nonnegative().nullable(),
  mono: z.boolean(),
});

/** An album measured as one programme: its tracks' gating blocks gated together. */
export const AlbumAnalysisSummarySchema = z.object({
  integratedLufs: Level,
  truePeakDbtp: Level,
  trackCount: z.int().nonnegative(),
});

export const TrackAnalysisResponseSchema = z.object({
  trackId: z.string(),
  measuredAt: z.iso.datetime(),
  analysis: AudioAnalysisSchema,
});

export type AudioAnalysis = z.infer<typeof AudioAnalysisSchema>;
export type AudioSpectrum = z.infer<typeof AudioSpectrumSchema>;
export type LoudnessHistogram = z.infer<typeof LoudnessHistogramSchema>;
export type TrackAnalysisSummary = z.infer<typeof TrackAnalysisSummarySchema>;
export type AlbumAnalysisSummary = z.infer<typeof AlbumAnalysisSummarySchema>;
export type TrackAnalysisResponse = z.infer<typeof TrackAnalysisResponseSchema>;

const toEnergy = (lufs: number) => 10 ** ((lufs + 0.691) / 10);
const toLufs = (energy: number) => (energy > 0 ? -0.691 + 10 * Math.log10(energy) : null);

/** Sum histograms, as if their blocks came from one programme. */
export function mergeLoudnessHistograms(
  histograms: readonly LoudnessHistogram[],
): LoudnessHistogram {
  const counts = new Map<number, number>();
  for (const histogram of histograms) {
    for (const [bin, count] of histogram) {
      counts.set(bin, (counts.get(bin) ?? 0) + count);
    }
  }
  return [...counts].toSorted(([left], [right]) => left - right);
}

/**
 * BS.1770 integrated loudness of a histogram, each bin counted at its centre: the absolute
 * gate is the histogram floor, the relative gate 10 LU below the mean of the blocks.
 */
export function integratedLoudness(histogram: LoudnessHistogram): number | null {
  const centre = (bin: number) => LOUDNESS_HISTOGRAM_FLOOR + (bin + 0.5) * LOUDNESS_HISTOGRAM_STEP;
  const mean = (threshold: number) => {
    let sum = 0;
    let total = 0;
    for (const [bin, count] of histogram) {
      if (centre(bin) > threshold) {
        sum += toEnergy(centre(bin)) * count;
        total += count;
      }
    }
    return total > 0 ? sum / total : null;
  };
  const absolute = mean(LOUDNESS_HISTOGRAM_FLOOR);
  const absoluteLufs = absolute === null ? null : toLufs(absolute);
  if (absoluteLufs === null) {
    return null;
  }
  const relative = mean(absoluteLufs - 10);
  return relative === null ? null : toLufs(relative);
}

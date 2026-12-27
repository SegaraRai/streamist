import { CUE_FRAMES_PER_SECOND } from "@streamist/core/cue";
import {
  DEFAULT_IMAGE_PRESET,
  plannedArtifacts,
  type RawSourceTag,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core/ingest";
import {
  ImagePaletteSchema,
  ImagePlaceholderSchema,
  releaseDateFromText,
  type ImagePalette,
} from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { AudioAnalysisSchema, mediaTypeForFormat, type AudioAnalysis } from "@streamist/core/media";
import { ArtifactIdSchema } from "@streamist/core/primitives";
import { clipLine, clipText, multiLine } from "@streamist/core/text";

/** Maximum credited names per role (tracks allow up to 100 total credits). */
const MAX_NAMES_PER_ROLE = 25;

interface ContainerDestination {
  url: string;
  content_type: string;
}

type ContainerBatchOutput =
  | {
      type: "audio";
      name: string;
      codec: "opus";
      bitrate_kbps: number;
      start_frame?: number;
      end_frame?: number;
      time_base?: number;
      prepend_silence_frames?: number;
      append_silence_frames?: number;
      output: ContainerDestination;
    }
  | {
      type: "image";
      name: string;
      width: number;
      quality: number;
      source: "input" | "embedded_artwork";
      picture: number;
      optional: boolean;
      output: ContainerDestination;
    }
  | {
      type: "picture";
      name: string;
      picture: number;
      /** The transcoder stores the picture with the type its tags declare. */
      output: { url: string };
    };

export type ContainerOperation =
  | {
      type: "batch";
      outputs: ContainerBatchOutput[];
      allow_embedded_cue?: boolean;
    }
  | {
      type: "inspect";
      kind: "image";
    }
  | {
      type: "inspect";
      kind: "audio";
      ranges: {
        name: string;
        start_frame?: number;
        end_frame?: number;
        time_base?: number;
        prepend_silence_frames?: number;
        append_silence_frames?: number;
      }[];
    };

export interface ContainerBatchRequest {
  job_id: string;
  input: {
    url: string;
    expected_sha256?: string;
  };
  operation: ContainerOperation;
}

export interface ContainerResult {
  job_id: string;
  status: "completed" | "cue_detected";
  /** Base64-encoded raw embedded CUE bytes, when `status` is `cue_detected`. */
  embedded_cue?: string;
  /** Audio stream duration in milliseconds, when known. */
  audio_duration_ms?: number | null;
  /** Source file measurements reported by the transcoder. */
  input: {
    bytes: number;
    sha256: string;
    crc32: number;
    audio_info?: {
      codec: string;
      lossless: boolean;
      sample_rate: number;
      bit_depth?: number | null;
      channels: number;
      bitrate_kbps?: number | null;
    };
    image_info?: {
      width: number;
      height: number;
      format: string;
      bit_depth: number;
      color_format: string;
      color_space: string;
      has_alpha: boolean;
    };
  };
  outputs: {
    name: string;
    bytes: number;
    content_type: string;
    sha256: string;
    crc32: number;
    duration_ms?: number;
    width?: number;
    height?: number;
    palette?: ImagePalette;
    placeholder?: string;
    analysis?: ContainerAudioAnalysis;
  }[];
  discarded_outputs?: string[];
  embedded_pictures?: {
    picture: number;
    sha256: string;
    media_type?: string | null;
    kind?: string | null;
    image_info?: {
      width: number;
      height: number;
      format: string;
      bit_depth: number;
      color_format: string;
      color_space: string;
      has_alpha: boolean;
    };
  }[];
  skipped_pictures?: number;
  source_metadata?: {
    title?: string;
    album?: string;
    artist?: string;
    album_artist?: string;
    track_number?: number;
    disc_number?: number;
    genre?: string;
    date?: string;
    comment?: string;
    isrc?: string;
    songwriter?: string;
    composer?: string;
    lyricist?: string;
    artists?: string[];
    album_artists?: string[];
    songwriters?: string[];
    composers?: string[];
    lyricists?: string[];
    lyrics?: string;
    bpm?: number;
    raw_tags?: RawSourceTag[];
  };
}

type Level = number | null;

/** The transcoder's analysis of one audio range, as `streamist-media` serialises it. */
export interface ContainerAudioAnalysis {
  algorithm: string;
  loudness: {
    integrated_lufs: Level;
    true_peak_dbtp: Level;
    loudness_range_lu: Level;
    max_momentary_lufs: Level;
    max_short_term_lufs: Level;
    histogram: [number, number][];
  };
  silence: {
    audible_start_ms: number | null;
    audible_end_ms: number | null;
    gaps: {
      start_ms: number;
      end_ms: number;
    }[];
  };
  waveform: {
    points: number;
    peak: string;
    rms: string;
  };
  signal: {
    mono: boolean;
    sample_rate: number;
    channels: number;
    pcm_sha256: string;
    sample_peak_dbfs: Level;
    clipped_samples: number;
    clip_events: number;
    effective_bit_depth?: number | null;
    stereo_correlation?: number | null;
  };
  spectrum?: {
    bins: number;
    nyquist_hz: number;
    mean: string;
    p95: string;
    effective_cutoff_hz: number | null;
    rolloff_99_hz: number | null;
    shelf_drop_db: number | null;
  };
}

/** Validate a transcoder analysis; serde omits no field, so a missing one is an error. */
export function mapContainerAnalysis(raw: ContainerAudioAnalysis): AudioAnalysis {
  const { loudness, silence, waveform, signal, spectrum } = raw;
  return AudioAnalysisSchema.parse({
    algorithm: raw.algorithm,
    loudness: {
      integratedLufs: loudness?.integrated_lufs,
      truePeakDbtp: loudness?.true_peak_dbtp,
      loudnessRangeLu: loudness?.loudness_range_lu,
      maxMomentaryLufs: loudness?.max_momentary_lufs,
      maxShortTermLufs: loudness?.max_short_term_lufs,
      histogram: loudness?.histogram,
    },
    silence: {
      audibleStartMs: silence?.audible_start_ms,
      audibleEndMs: silence?.audible_end_ms,
      gaps: silence?.gaps?.map((gap) => ({
        startMs: gap.start_ms,
        endMs: gap.end_ms,
      })),
    },
    waveform: {
      points: waveform?.points,
      peak: waveform?.peak,
      rms: waveform?.rms,
    },
    signal: {
      mono: signal?.mono,
      sampleRate: signal?.sample_rate,
      channels: signal?.channels,
      pcmSha256: signal?.pcm_sha256,
      samplePeakDbfs: signal?.sample_peak_dbfs,
      clippedSamples: signal?.clipped_samples,
      clipEvents: signal?.clip_events,
      ...(signal?.effective_bit_depth === undefined
        ? {}
        : { effectiveBitDepth: signal.effective_bit_depth }),
      ...(signal?.stereo_correlation === undefined
        ? {}
        : { stereoCorrelation: signal.stereo_correlation }),
    },
    ...(spectrum === undefined
      ? {}
      : {
          spectrum: {
            bins: spectrum.bins,
            nyquistHz: spectrum.nyquist_hz,
            mean: spectrum.mean,
            p95: spectrum.p95,
            effectiveCutoffHz: spectrum.effective_cutoff_hz,
            rolloff99Hz: spectrum.rolloff_99_hz,
            shelfDropDb: spectrum.shelf_drop_db,
          },
        }),
  });
}

export function mapContainerSourceMetadata(
  result: ContainerResult,
): TransformResult["sourceMetadata"] {
  const source = result.source_metadata;
  if (!source) {
    return undefined;
  }
  const text = (value: string | undefined, limit: number) =>
    clipLine(value ?? "", limit) || undefined;
  const numbered = (value: number | undefined, from: number) =>
    value !== undefined && Number.isInteger(value) && value >= from && value <= LIMITS.trackNumber;
  // Comments and lyrics keep their line breaks.
  const lines = (value: string | undefined, limit: number) =>
    clipText(multiLine(value ?? ""), limit) || undefined;
  const names = (values: string[] | undefined) => {
    const named = [...new Set(values?.map((value) => text(value, 512)).filter(Boolean))].slice(
      0,
      MAX_NAMES_PER_ROLE,
    ) as string[];
    return named.length > 1 ? named : undefined;
  };
  const artists = names(source.artists);
  const albumArtists = names(source.album_artists);
  const songwriters = names(source.songwriters);
  const composers = names(source.composers);
  const lyricists = names(source.lyricists);
  const comment = lines(source.comment, 20_000);
  const lyrics = lines(source.lyrics, 200_000);
  const releaseDate = releaseDateFromText(text(source.date, 64));
  return {
    ...(text(source.title, 512) ? { title: text(source.title, 512) } : {}),
    ...(text(source.album, 512) ? { album: text(source.album, 512) } : {}),
    ...(text(source.artist, 512) ? { artist: text(source.artist, 512) } : {}),
    ...(text(source.album_artist, 512) ? { albumArtist: text(source.album_artist, 512) } : {}),
    ...(numbered(source.track_number, 0) ? { trackNumber: source.track_number } : {}),
    ...(numbered(source.disc_number, 1) ? { discNumber: source.disc_number } : {}),
    ...(text(source.genre, 256) ? { genre: text(source.genre, 256) } : {}),
    ...(releaseDate ? { releaseDate } : {}),
    ...(comment ? { comment } : {}),
    ...(text(source.isrc, 128) ? { isrc: text(source.isrc, 128) } : {}),
    ...(text(source.songwriter, 512) ? { songwriter: text(source.songwriter, 512) } : {}),
    ...(text(source.composer, 512) ? { composer: text(source.composer, 512) } : {}),
    ...(text(source.lyricist, 512) ? { lyricist: text(source.lyricist, 512) } : {}),
    ...(artists ? { artists } : {}),
    ...(albumArtists ? { albumArtists } : {}),
    ...(songwriters ? { songwriters } : {}),
    ...(composers ? { composers } : {}),
    ...(lyricists ? { lyricists } : {}),
    ...(lyrics ? { lyrics } : {}),
    ...(source.bpm !== undefined && source.bpm > 0 && source.bpm <= LIMITS.bpm
      ? { bpm: source.bpm }
      : {}),
  };
}

export function toContainerBatchRequest(
  command: TransformCommand,
  inputUrl: string,
  outputUrls: ReadonlyMap<string, string>,
): ContainerBatchRequest {
  if (command.inspectPlan) {
    const operation: ContainerOperation =
      command.inspectPlan.kind === "image"
        ? { type: "inspect", kind: "image" }
        : {
            type: "inspect",
            kind: "audio",
            ranges: command.inspectPlan.tracks.map(({ trackId, cueRange }) => ({
              name: trackId,
              ...(cueRange
                ? {
                    start_frame: cueRange.startFrame,
                    ...(cueRange.endFrame === null ? {} : { end_frame: cueRange.endFrame }),
                    time_base: CUE_FRAMES_PER_SECOND,
                    prepend_silence_frames: cueRange.prependSilenceFrames,
                    append_silence_frames: cueRange.appendSilenceFrames,
                  }
                : {}),
            })),
          };
    return {
      job_id: `${command.jobId}:${command.itemId}`,
      input: {
        url: inputUrl,
        ...(command.expectedSourceSha256 ? { expected_sha256: command.expectedSourceSha256 } : {}),
      },
      operation,
    };
  }
  return {
    job_id: `${command.jobId}:${command.itemId}`,
    input: {
      url: inputUrl,
      ...(command.expectedSourceSha256 ? { expected_sha256: command.expectedSourceSha256 } : {}),
    },
    operation: {
      type: "batch",
      ...(command.allowEmbeddedCue ? { allow_embedded_cue: true } : {}),
      outputs: plannedArtifacts(command).map((artifact) => {
        const outputUrl = outputUrls.get(artifact.artifactId);
        if (!outputUrl) {
          throw new Error(`Missing output URL for ${artifact.artifactId}`);
        }
        if (artifact.spec.kind === "audio") {
          const cueRange = artifact.spec.cueRange;
          return {
            type: "audio",
            name: artifact.artifactId,
            codec: artifact.spec.format,
            bitrate_kbps: artifact.spec.bitrateKbps,
            ...(cueRange
              ? {
                  start_frame: cueRange.startFrame,
                  ...(cueRange.endFrame === null ? {} : { end_frame: cueRange.endFrame }),
                  time_base: CUE_FRAMES_PER_SECOND,
                  prepend_silence_frames: cueRange.prependSilenceFrames,
                  append_silence_frames: cueRange.appendSilenceFrames,
                }
              : {}),
            output: {
              url: outputUrl,
              content_type: mediaTypeForFormat(artifact.spec.format),
            },
          };
        }
        if (artifact.spec.kind === "picture") {
          return {
            type: "picture",
            name: artifact.artifactId,
            picture: artifact.spec.picture,
            output: { url: outputUrl },
          };
        }
        if (artifact.spec.format !== "avif") {
          throw new Error("Only AVIF image outputs are enabled");
        }
        return {
          type: "image",
          name: artifact.artifactId,
          width: artifact.spec.width,
          quality: artifact.spec.quality ?? DEFAULT_IMAGE_PRESET.quality,
          source: artifact.spec.source,
          picture: artifact.spec.picture,
          optional: artifact.optional,
          output: {
            url: outputUrl,
            content_type: mediaTypeForFormat(artifact.spec.format),
          },
        };
      }),
    },
  };
}

export function mapContainerResult(
  command: TransformCommand,
  result: ContainerResult,
): TransformResult["artifacts"] {
  const expectedJobId = `${command.jobId}:${command.itemId}`;
  if (result.job_id !== expectedJobId || result.status !== "completed") {
    throw new Error("Transcoder result identity or status did not match the request");
  }
  if (command.inspectPlan) {
    if (command.inspectPlan.kind === "image") {
      const output = result.outputs[0];
      if (!output) {
        throw new Error("Missing transcoder image inspect output");
      }
      if (output.palette !== undefined && !ImagePaletteSchema.safeParse(output.palette).success) {
        throw new Error("Invalid transcoder image palette for inspect");
      }
      if (
        output.placeholder !== undefined &&
        !ImagePlaceholderSchema.safeParse(output.placeholder).success
      ) {
        throw new Error("Invalid transcoder image placeholder for inspect");
      }
      return [
        {
          outcome: "ready" as const,
          // An inspection produces no artifact; its result names the image it measured.
          artifactId: ArtifactIdSchema.parse(command.inspectPlan.imageId),
          objectKey: "",
          byteSize: 0,
          sha256: output.sha256,
          crc32: 0,
          ...(output.width === undefined ? {} : { width: output.width }),
          ...(output.height === undefined ? {} : { height: output.height }),
          ...(output.palette === undefined
            ? {}
            : { palette: ImagePaletteSchema.parse(output.palette) }),
          ...(output.placeholder === undefined
            ? {}
            : { placeholder: ImagePlaceholderSchema.parse(output.placeholder) }),
        },
      ];
    }
    const byName = new Map(result.outputs.map((output) => [output.name, output]));
    return command.inspectPlan.tracks.map(({ trackId }) => {
      const output = byName.get(trackId);
      if (!output?.analysis) {
        throw new Error(`Missing transcoder audio inspect analysis for ${trackId}`);
      }
      let analysis: AudioAnalysis;
      try {
        analysis = mapContainerAnalysis(output.analysis);
      } catch {
        throw new Error(`Invalid transcoder audio analysis for ${trackId}`);
      }
      return {
        outcome: "ready" as const,
        artifactId: ArtifactIdSchema.parse(trackId),
        objectKey: "",
        byteSize: 0,
        sha256: output.sha256,
        crc32: 0,
        ...(output.duration_ms === undefined ? {} : { durationMs: output.duration_ms }),
        analysis,
      };
    });
  }
  const planned = plannedArtifacts(command);
  const discarded = new Set(result.discarded_outputs ?? []);
  if (result.outputs.length + discarded.size !== planned.length) {
    throw new Error("Transcoder result output count did not match planned artifacts");
  }

  const outputs = new Map<string, ContainerResult["outputs"][number]>();
  for (const output of result.outputs) {
    if (outputs.has(output.name)) {
      throw new Error(`Duplicate transcoder output ${output.name}`);
    }
    if (
      !Number.isSafeInteger(output.bytes) ||
      output.bytes < 0 ||
      !/^[\da-f]{64}$/iu.test(output.sha256) ||
      (output.duration_ms !== undefined &&
        (!Number.isSafeInteger(output.duration_ms) || output.duration_ms < 0)) ||
      (output.width !== undefined && (!Number.isSafeInteger(output.width) || output.width <= 0)) ||
      (output.height !== undefined && (!Number.isSafeInteger(output.height) || output.height <= 0))
    ) {
      throw new Error(`Invalid transcoder output metadata for ${output.name}`);
    }
    if (output.palette !== undefined && !ImagePaletteSchema.safeParse(output.palette).success) {
      throw new Error(`Invalid transcoder image palette for ${output.name}`);
    }
    if (
      output.placeholder !== undefined &&
      !ImagePlaceholderSchema.safeParse(output.placeholder).success
    ) {
      throw new Error(`Invalid transcoder image placeholder for ${output.name}`);
    }
    outputs.set(output.name, output);
  }
  if (
    discarded.size !== (result.discarded_outputs ?? []).length ||
    [...discarded].some((name) => outputs.has(name))
  ) {
    throw new Error("Transcoder returned duplicate output identities");
  }

  // Omit placeholder embedded-picture slots that the audio file did not contain.
  const pictureIds = new Set(
    planned.slice(command.artifacts.length).map(({ artifactId }) => artifactId as string),
  );
  return planned.flatMap((artifact): TransformResult["artifacts"] => {
    const output = outputs.get(artifact.artifactId);
    if (!output && pictureIds.has(artifact.artifactId) && discarded.has(artifact.artifactId)) {
      return [];
    }
    if (!output && discarded.has(artifact.artifactId)) {
      if (!artifact.optional) {
        throw new Error(`Required transcoder output was discarded: ${artifact.artifactId}`);
      }
      return [
        {
          outcome: "discarded" as const,
          artifactId: artifact.artifactId,
          code: "optional_source_missing",
          message: "The file embeds no such picture",
        },
      ];
    }
    if (!output) {
      throw new Error(`Missing transcoder output ${artifact.artifactId}`);
    }
    // Embedded pictures preserve the content type declared in their tags.
    const expectedContentType =
      artifact.spec.kind === "picture"
        ? output.content_type
        : mediaTypeForFormat(artifact.spec.format);
    if (output.content_type !== expectedContentType) {
      throw new Error(`Unexpected media type for ${artifact.artifactId}`);
    }
    if (artifact.spec.kind === "image" && output.palette === undefined) {
      throw new Error(`Missing transcoder image palette for ${artifact.artifactId}`);
    }
    if (artifact.spec.kind !== "audio" && output.analysis !== undefined) {
      throw new Error(`Unexpected transcoder analysis for ${artifact.artifactId}`);
    }
    let analysis: AudioAnalysis | undefined;
    if (output.analysis !== undefined) {
      try {
        analysis = mapContainerAnalysis(output.analysis);
      } catch {
        throw new Error(`Invalid transcoder audio analysis for ${artifact.artifactId}`);
      }
    }
    return [
      {
        outcome: "ready" as const,
        artifactId: artifact.artifactId,
        objectKey: artifact.destinationObjectKey,
        byteSize: output.bytes,
        sha256: output.sha256,
        crc32: output.crc32,
        ...(output.duration_ms === undefined ? {} : { durationMs: output.duration_ms }),
        ...(output.width === undefined ? {} : { width: output.width }),
        ...(output.height === undefined ? {} : { height: output.height }),
        ...(output.palette === undefined
          ? {}
          : { palette: ImagePaletteSchema.parse(output.palette) }),
        ...(output.placeholder === undefined
          ? {}
          : { placeholder: ImagePlaceholderSchema.parse(output.placeholder) }),
        ...(analysis === undefined ? {} : { analysis }),
      },
    ];
  });
}

function mapSourceAudioInfo(
  raw: NonNullable<ContainerResult["input"]["audio_info"]>,
): NonNullable<TransformResult["source"]["audio"]> {
  return {
    codec: raw.codec,
    lossless: raw.lossless,
    sampleRate: raw.sample_rate,
    ...(raw.bit_depth != null ? { bitDepth: raw.bit_depth } : {}),
    channels: raw.channels,
    ...(raw.bitrate_kbps != null ? { bitrateKbps: raw.bitrate_kbps } : {}),
  };
}

function mapSourceImageInfo(
  raw: NonNullable<ContainerResult["input"]["image_info"]>,
): NonNullable<TransformResult["source"]["image"]> {
  return {
    width: raw.width,
    height: raw.height,
    format: raw.format,
    bitDepth: raw.bit_depth,
    colorFormat: raw.color_format,
    colorSpace: raw.color_space,
    hasAlpha: raw.has_alpha,
  };
}

/** Maps source file measurements reported by the transcoder for persistence on ingest. */
export function mapContainerSource(result: ContainerResult): TransformResult["source"] {
  return {
    byteSize: result.input.bytes,
    sha256: result.input.sha256,
    crc32: result.input.crc32,
    ...(result.input.audio_info ? { audio: mapSourceAudioInfo(result.input.audio_info) } : {}),
    ...(result.input.image_info ? { image: mapSourceImageInfo(result.input.image_info) } : {}),
  };
}

/** Maps embedded pictures extracted by the transcoder and the count of any skipped pictures. */
export function mapContainerPictures(
  result: ContainerResult,
): Pick<TransformResult, "pictures" | "skippedPictures"> {
  const pictures = (result.embedded_pictures ?? []).map((picture) => ({
    picture: picture.picture,
    sha256: picture.sha256.toLowerCase(),
    mediaType: picture.media_type?.trim() || "application/octet-stream",
    kind: picture.kind?.trim() || null,
    ...(picture.image_info ? { image: mapSourceImageInfo(picture.image_info) } : {}),
  }));
  return {
    ...(pictures.length ? { pictures } : {}),
    ...(result.skipped_pictures ? { skippedPictures: result.skipped_pictures } : {}),
  };
}

/** Returns the artifacts to verify in R2: all planned artifacts plus any extracted embedded pictures. */
export function producedArtifacts(
  command: TransformCommand,
  result: ContainerResult,
): TransformCommand["artifacts"] {
  const produced = new Set(result.outputs.map(({ name }) => name));
  return plannedArtifacts(command).filter(
    (artifact, index) => index < command.artifacts.length || produced.has(artifact.artifactId),
  );
}

export function verifyContainerObjects(
  command: TransformCommand,
  result: ContainerResult,
  objectSizes: ReadonlyMap<string, number | null>,
): void {
  const outputs = new Map(result.outputs.map((output) => [output.name, output]));
  for (const artifact of producedArtifacts(command, result)) {
    const output = outputs.get(artifact.artifactId);
    if (output) {
      if (objectSizes.get(artifact.artifactId) !== output.bytes) {
        throw new Error(`Transformed object verification failed for ${artifact.artifactId}`);
      }
    } else if (!artifact.optional || objectSizes.get(artifact.artifactId) !== null) {
      throw new Error(`Transformed object verification failed for ${artifact.artifactId}`);
    }
  }
}

import {
  mediaTypeForFormat,
  DEFAULT_IMAGE_PRESET,
  ImagePaletteSchema,
  type ImagePalette,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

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
      optional: boolean;
      output: ContainerDestination;
    };

export interface ContainerBatchRequest {
  job_id: string;
  input: {
    url: string;
    expected_sha256: string;
  };
  operation: {
    type: "batch";
    outputs: ContainerBatchOutput[];
  };
}

export interface ContainerResult {
  job_id: string;
  status: "completed";
  outputs: Array<{
    name: string;
    bytes: number;
    content_type: string;
    sha256: string;
    duration_ms?: number;
    width?: number;
    height?: number;
    palette?: ImagePalette;
  }>;
  discarded_outputs?: string[];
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
  };
}

export function mapContainerSourceMetadata(
  result: ContainerResult,
): TransformResult["sourceMetadata"] {
  const source = result.source_metadata;
  if (!source) {
    return undefined;
  }
  const text = (value: string | undefined, limit: number) => {
    const normalized = value?.replaceAll(/\s+/gu, " ").trim();
    return normalized ? Array.from(normalized).slice(0, limit).join("") : undefined;
  };
  const date = text(source.date, 64)?.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?/u);
  const candidateDate = date
    ? `${date[1]}-${(date[2] ?? "1").padStart(2, "0")}-${(date[3] ?? "1").padStart(2, "0")}`
    : undefined;
  const releaseDate =
    candidateDate &&
    !Number.isNaN(Date.parse(`${candidateDate}T00:00:00Z`)) &&
    new Date(`${candidateDate}T00:00:00Z`).toISOString().startsWith(candidateDate)
      ? candidateDate
      : undefined;
  return {
    ...(text(source.title, 512) ? { title: text(source.title, 512) } : {}),
    ...(text(source.album, 512) ? { album: text(source.album, 512) } : {}),
    ...(text(source.artist, 512) ? { artist: text(source.artist, 512) } : {}),
    ...(text(source.album_artist, 512) ? { albumArtist: text(source.album_artist, 512) } : {}),
    ...(Number.isSafeInteger(source.track_number) && (source.track_number ?? -1) >= 0
      ? { trackNumber: source.track_number }
      : {}),
    ...(Number.isSafeInteger(source.disc_number) && (source.disc_number ?? 0) > 0
      ? { discNumber: source.disc_number }
      : {}),
    ...(text(source.genre, 256) ? { genre: text(source.genre, 256) } : {}),
    ...(releaseDate ? { releaseDate } : {}),
    ...(text(source.comment, 20_000) ? { comment: text(source.comment, 20_000) } : {}),
    ...(text(source.isrc, 128) ? { isrc: text(source.isrc, 128) } : {}),
    ...(text(source.songwriter, 512) ? { songwriter: text(source.songwriter, 512) } : {}),
  };
}

export function toContainerBatchRequest(
  command: TransformCommand,
  inputUrl: string,
  outputUrls: ReadonlyMap<string, string>,
): ContainerBatchRequest {
  return {
    job_id: `${command.jobId}:${command.itemId}`,
    input: { url: inputUrl, expected_sha256: command.expectedSourceSha256 },
    operation: {
      type: "batch",
      outputs: command.artifacts.map((artifact) => {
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
                  time_base: cueRange.timeBase,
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
        if (artifact.spec.format !== "avif") {
          throw new Error("Only AVIF image outputs are enabled");
        }
        return {
          type: "image",
          name: artifact.artifactId,
          width: artifact.spec.width,
          quality: artifact.spec.quality ?? DEFAULT_IMAGE_PRESET.quality,
          source: artifact.spec.source,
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
  const discarded = new Set(result.discarded_outputs ?? []);
  if (result.outputs.length + discarded.size !== command.artifacts.length) {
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
    outputs.set(output.name, output);
  }
  if (
    discarded.size !== (result.discarded_outputs ?? []).length ||
    [...discarded].some((name) => outputs.has(name))
  ) {
    throw new Error("Transcoder returned duplicate output identities");
  }

  return command.artifacts.map((artifact) => {
    const output = outputs.get(artifact.artifactId);
    if (!output && discarded.has(artifact.artifactId)) {
      if (!artifact.optional) {
        throw new Error(`Required transcoder output was discarded: ${artifact.artifactId}`);
      }
      return {
        outcome: "discarded" as const,
        artifactId: artifact.artifactId,
        code: "optional_source_missing",
        message: "Optional embedded artwork was not present",
      };
    }
    if (!output) {
      throw new Error(`Missing transcoder output ${artifact.artifactId}`);
    }
    const expectedContentType = mediaTypeForFormat(artifact.spec.format);
    if (output.content_type !== expectedContentType) {
      throw new Error(`Unexpected media type for ${artifact.artifactId}`);
    }
    if (artifact.spec.kind === "image" && output.palette === undefined) {
      throw new Error(`Missing transcoder image palette for ${artifact.artifactId}`);
    }
    return {
      outcome: "ready",
      artifactId: artifact.artifactId,
      objectKey: artifact.destinationObjectKey,
      byteSize: output.bytes,
      sha256: output.sha256,
      ...(output.duration_ms === undefined ? {} : { durationMs: output.duration_ms }),
      ...(output.width === undefined ? {} : { width: output.width }),
      ...(output.height === undefined ? {} : { height: output.height }),
      ...(output.palette === undefined
        ? {}
        : { palette: ImagePaletteSchema.parse(output.palette) }),
    };
  });
}

export function verifyContainerObjects(
  command: TransformCommand,
  result: ContainerResult,
  objectSizes: ReadonlyMap<string, number | null>,
): void {
  const outputs = new Map(result.outputs.map((output) => [output.name, output]));
  for (const artifact of command.artifacts) {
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

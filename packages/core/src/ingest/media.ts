import { z } from "zod";

import { CueTextEncodingSchema } from "../cue/cue-encoding.ts";
import {
  FrameCueRangeSchema,
  ImageOwnerSchema,
  ImagePaletteSchema,
  ImagePlaceholderSchema,
  ImageRoleSchema,
  MAX_CUE_FILE_INDEX,
  ReleaseDateSchema,
  SourceAudioInfoSchema,
  SourceImageInfoSchema,
  SourceTagsSchema,
} from "../library/entities.ts";
import { LIMITS } from "../limits.ts";
import { AudioAnalysisSchema } from "../media/audio-analysis.ts";
import { ENCODED_IMAGE_FORMATS } from "../media/media-types.ts";
import {
  SourceFileKindSchema,
  isAttachable,
  uploadKind,
  type SourceFileKind,
} from "../media/upload-formats.ts";
import {
  AlbumIdSchema,
  ArtifactIdSchema,
  AudioVariantIdSchema,
  ByteSizeSchema,
  Crc32Schema,
  ImageIdSchema,
  ImageVariantIdSchema,
  JobIdSchema,
  JobItemIdSchema,
  Sha256Schema,
  SourceFileIdSchema,
  SourceIdSchema,
  TrackIdSchema,
  UserIdSchema,
} from "../primitives.ts";
import {
  CATALOG_MAX_LENGTH,
  CUE_FLAG_MAX_LENGTH,
  ERROR_CODE_MAX_LENGTH,
  ERROR_MESSAGE_MAX_LENGTH,
  FILENAME_MAX_LENGTH,
  GENRE_MAX_LENGTH,
  ISRC_MAX_LENGTH,
  LONG_TEXT_MAX_LENGTH,
  LYRICS_MAX_LENGTH,
  MEDIA_TYPE_MAX_LENGTH,
  OBJECT_KEY_MAX_LENGTH,
  ROLE_LABEL_MAX_LENGTH,
  TEXT_MAX_LENGTH,
  clipLine,
  lineInput,
} from "../text/text.ts";

/** Files this large or larger upload in parts; smaller ones in one request. */
export const UPLOAD_MULTIPART_THRESHOLD_BYTES = 64 * 1024 * 1024;

/** The size of every part of a multipart upload but the last. */
export const UPLOAD_PART_BYTES = 64 * 1024 * 1024;

const ETAG_MAX_LENGTH = 1_024;

// Product defaults for new uploads. Existing jobs retain their own transform specs.
export const DEFAULT_AUDIO_PRESETS = [
  {
    kind: "audio",
    format: "opus",
    bitrateKbps: 96,
    qualityTier: "mobile",
  },
  {
    kind: "audio",
    format: "opus",
    bitrateKbps: 192,
    qualityTier: "high",
  },
] as const satisfies readonly Omit<z.infer<typeof AudioTransformSpecSchema>, "cueRange">[];

export const DEFAULT_IMAGE_PRESET = {
  kind: "image",
  format: "avif",
  fit: "inside",
  quality: 80,
  widths: [80, 160, 320, 640, 960, 1_600, 2_560, 4_096],
} as const;

export const UploadPartSchema = z.object({
  partNumber: z.int().min(1).max(LIMITS.uploadParts),
  byteSize: ByteSizeSchema.positive(),
});

export const CueAudioBindingSchema = z.object({
  cueSheetSourceFileId: SourceFileIdSchema.describe(
    "The sourceFileId of the CUE sheet, staged earlier in the same import.",
  ),
  cueFileIndex: z
    .int()
    .nonnegative()
    .max(MAX_CUE_FILE_INDEX)
    .describe("Which FILE line of the CUE sheet names this audio, counted from 0."),
  cueFileName: z
    .string()
    .min(1)
    .max(FILENAME_MAX_LENGTH)
    .describe("The file name that FILE line gives."),
});

export type CueAudioBinding = z.infer<typeof CueAudioBindingSchema>;

/**
 * How large a file that comes with the music may be: a CUE sheet and lyrics are read as text, the
 * others are kept as they are. Null for music and images, which have the limit of any upload.
 */
export function companionFileLimit(file: {
  kind: SourceFileKind;
  filename: string;
}): number | null {
  if (file.kind !== "cueSheet" && file.kind !== "supplemental") {
    return null;
  }
  return isAttachable(file) ? LIMITS.attachmentBytes : LIMITS.textFileBytes;
}

function requestedKind(request: {
  filename: string;
  mediaType?: string | undefined;
  kind?: SourceFileKind | undefined;
  attachmentAlbumId?: string | undefined;
}): SourceFileKind {
  const named = uploadKind({
    name: request.filename,
    ...(request.mediaType ? { type: request.mediaType } : {}),
  });
  if (request.attachmentAlbumId) {
    // Music and images have a place of their own; a CUE sheet kept with an album splits nothing.
    return named === "cueSheet" ? "supplemental" : named;
  }
  return request.kind ?? named;
}

export const CreateUploadRequestSchema = z
  .object({
    sourceId: SourceIdSchema.optional(),
    filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH),
    /** Only consulted when the filename's extension names no known format. */
    mediaType: z.string().trim().min(1).max(MEDIA_TYPE_MAX_LENGTH).optional(),
    byteSize: ByteSizeSchema.positive(),
    /**
     * Optional: the server measures every file itself. When given, the file must match it.
     */
    sha256: Sha256Schema.optional(),
    /** Taken from the filename, or else the media type, when absent. */
    kind: SourceFileKindSchema.optional(),
    cueBinding: CueAudioBindingSchema.optional(),
    /** The encoding a CUE sheet is read in; detected from its bytes when absent. */
    textEncoding: CueTextEncodingSchema.optional(),
    imageOwner: ImageOwnerSchema.optional(),
    imageName: lineInput().optional(),
    imageRole: ImageRoleSchema.nullable().optional(),
    /** Keeps the file with this album as it is, once uploaded. It takes no commit and makes no job. */
    attachmentAlbumId: AlbumIdSchema.optional(),
  })
  .transform((request) => ({
    ...request,
    kind: requestedKind(request),
  }))
  .superRefine((request, context) => {
    if (request.kind !== "image") {
      for (const field of ["imageOwner", "imageName", "imageRole"] as const) {
        if (request[field] !== undefined) {
          context.addIssue({
            code: "custom",
            path: [field],
            message: `${field} is only valid for image uploads`,
          });
        }
      }
    }
    if (request.attachmentAlbumId && request.kind !== "supplemental") {
      context.addIssue({
        code: "custom",
        path: ["attachmentAlbumId"],
        message: "Music and images cannot be attachments; import music, and add images as images",
      });
    }
    if (request.attachmentAlbumId && request.sourceId) {
      context.addIssue({
        code: "custom",
        path: ["sourceId"],
        message: "An attachment is not part of an import",
      });
    }
    if (request.imageRole === "heroBackground" && request.imageOwner?.type !== "artist") {
      context.addIssue({
        code: "custom",
        path: ["imageRole"],
        message: "heroBackground is only valid for artist images",
      });
    }
    if (request.cueBinding && request.kind !== "audio") {
      context.addIssue({
        code: "custom",
        path: ["cueBinding"],
        message: "cueBinding is only valid for audio uploads",
      });
    }
    if (request.textEncoding && request.kind !== "cueSheet") {
      context.addIssue({
        code: "custom",
        path: ["textEncoding"],
        message: "textEncoding is only valid for CUE sheet uploads",
      });
    }
    if (request.cueBinding && !request.sourceId) {
      context.addIssue({
        code: "custom",
        path: ["sourceId"],
        message: "cueBinding requires an explicit sourceId",
      });
    }
    // The Worker reads these to measure them, as the transcoder never sees them.
    const limit = companionFileLimit(request);
    if (limit !== null && request.byteSize > limit) {
      context.addIssue({
        code: "custom",
        path: ["byteSize"],
        message: `${request.filename} must not exceed ${String(limit / (1024 * 1024))} MiB`,
      });
    }
  });

export const CreateUploadResponseSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("single"),
    sourceId: SourceIdSchema,
    sourceFileId: SourceFileIdSchema,
    uploadUrl: z.url(),
    expiresAt: z.iso.datetime({
      offset: true,
    }),
  }),
  z.object({
    mode: z.literal("multipart"),
    sourceId: SourceIdSchema,
    sourceFileId: SourceFileIdSchema,
    uploadId: z.string().min(1),
    partSize: ByteSizeSchema.positive(),
    expiresAt: z.iso.datetime({
      offset: true,
    }),
  }),
  z.object({
    mode: z.literal("existing"),
    sourceId: SourceIdSchema,
    sourceFileId: SourceFileIdSchema,
  }),
]);

/** One part of a multipart upload: where it starts in the file and how long it is. */
export interface UploadPart {
  partNumber: number;
  offset: number;
  byteSize: number;
}

export function planUploadParts(byteSize: number, partSize: number): UploadPart[] {
  if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
    throw new RangeError("byteSize must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(partSize) || partSize <= 0) {
    throw new RangeError("partSize must be a positive safe integer");
  }

  const parts: UploadPart[] = [];
  for (let offset = 0, partNumber = 1; offset < byteSize; offset += partSize, partNumber++) {
    parts.push({
      partNumber,
      offset,
      byteSize: Math.min(partSize, byteSize - offset),
    });
  }
  return parts;
}

export const SignUploadPartsRequestSchema = z.object({
  sourceFileId: SourceFileIdSchema,
  uploadId: z.string().min(1),
  parts: z.array(UploadPartSchema).min(1).max(LIMITS.partsPerRequest),
});

export const CompleteUploadRequestSchema = z.object({
  sourceFileId: SourceFileIdSchema,
  uploadId: z.string().min(1).optional(),
  parts: z
    .array(
      z.object({
        partNumber: z.int().min(1).max(LIMITS.uploadParts),
        etag: z.string().min(1),
      }),
    )
    .max(LIMITS.uploadParts)
    .default([]),
  /** Optional; checked against the SHA-256 the upload declared, when both are given. */
  sha256: Sha256Schema.optional(),
});

export const UploadCheckpointPartSchema = z.object({
  partNumber: z.int().min(1).max(LIMITS.uploadParts),
  etag: z.string().trim().min(1).max(ETAG_MAX_LENGTH),
  byteSize: ByteSizeSchema.positive(),
});

export const CheckpointUploadPartsRequestSchema = z.object({
  uploadId: z.string().min(1),
  parts: z.array(UploadCheckpointPartSchema).min(1).max(LIMITS.partsPerRequest),
});

export const PendingUploadSchema = z
  .object({
    sourceId: SourceIdSchema,
    sourceFileId: SourceFileIdSchema,
    mode: z.enum(["single", "multipart"]),
    uploadId: z.string().min(1).nullable(),
    filename: z.string().min(1),
    kind: SourceFileKindSchema,
    cueBinding: CueAudioBindingSchema.nullable().default(null),
    mediaType: z.string().min(1),
    byteSize: ByteSizeSchema.positive(),
    createdAt: z.iso.datetime({
      offset: true,
    }),
    lastActivityAt: z.iso.datetime({
      offset: true,
    }),
    uploadUrl: z.url().nullable(),
    expiresAt: z.iso
      .datetime({
        offset: true,
      })
      .nullable(),
    checkpointedParts: z.array(UploadCheckpointPartSchema),
  })
  .superRefine((upload, context) => {
    if (upload.mode === "single" && (!upload.uploadUrl || !upload.expiresAt)) {
      context.addIssue({
        code: "custom",
        path: ["uploadUrl"],
        message: "Single-part uploads require a signed URL and expiry",
      });
    }
    if (upload.mode === "multipart" && (upload.uploadUrl || upload.expiresAt)) {
      context.addIssue({
        code: "custom",
        path: ["uploadUrl"],
        message: "Multipart uploads use signed part URLs",
      });
    }
  });

export const AudioTransformSpecSchema = z.object({
  kind: z.literal("audio"),
  format: z.literal("opus"),
  bitrateKbps: z.int().positive().max(LIMITS.opusKbps),
  qualityTier: z.enum(["mobile", "high"]),
  cueRange: FrameCueRangeSchema.nullable().default(null),
});

export const ImageTransformSpecSchema = z.object({
  kind: z.literal("image"),
  format: z.enum(ENCODED_IMAGE_FORMATS),
  source: z.enum(["input", "embedded_artwork"]).default("input"),
  /** The embedded picture an `embedded_artwork` output renders, counting from 0. */
  picture: z
    .int()
    .nonnegative()
    .max(LIMITS.embeddedPictures - 1)
    .default(0),
  fit: z.enum(["contain", "cover", "inside"]).default("inside"),
  width: z.int().positive().max(LIMITS.imageWidth),
  height: z.int().positive().max(LIMITS.imageWidth),
  quality: z.int().min(1).max(100).optional(),
});

/**
 * The widths an image `sourceWidth` wide is rendered at: each preset width, never enlarged, once.
 * An image whose variants have other widths was rendered by an older preset.
 */
export function imageRenditionWidths(sourceWidth: number): number[] {
  return [
    ...new Set(DEFAULT_IMAGE_PRESET.widths.map((width) => Math.min(width, sourceWidth))),
  ].toSorted((left, right) => left - right);
}

/** An embedded picture, stored as the audio file holds it. */
export const PictureTransformSpecSchema = z.object({
  kind: z.literal("picture"),
  picture: z
    .int()
    .nonnegative()
    .max(LIMITS.embeddedPictures - 1),
});

export const TransformSpecSchema = z.discriminatedUnion("kind", [
  AudioTransformSpecSchema,
  ImageTransformSpecSchema,
  PictureTransformSpecSchema,
]);

const IngestArtistNameSchema = z.string().trim().min(1).max(TEXT_MAX_LENGTH);

/** A named contributor to a track other than its performers, credited as an artist on import. */
const IngestContributorSchema = z.object({
  name: IngestArtistNameSchema,
  role: z.enum(["composer", "lyricist"]),
  roleLabel: z.string().trim().min(1).max(ROLE_LABEL_MAX_LENGTH).optional(),
});

export type IngestContributor = z.infer<typeof IngestContributorSchema>;

/**
 * The contributors a source names. A songwriter wrote both words and music, so it is credited as
 * a composer that says so, and only when the source names no composer or lyricist of its own.
 */
export function ingestContributors(source: {
  songwriter?: string | readonly string[] | null | undefined;
  composer?: string | readonly string[] | null | undefined;
  lyricist?: string | readonly string[] | null | undefined;
}): IngestContributor[] {
  const names = (value: string | readonly string[] | null | undefined) =>
    (typeof value === "string" ? [value] : (value ?? []))
      .map((name) => clipLine(name))
      .filter(Boolean);
  const composers = names(source.composer);
  const lyricists = names(source.lyricist);
  if (!composers.length && !lyricists.length) {
    return names(source.songwriter).map((name) => ({
      name,
      role: "composer",
      roleLabel: "Songwriter",
    }));
  }
  return [
    ...composers.map((name) => ({
      name,
      role: "composer" as const,
    })),
    ...lyricists.map((name) => ({
      name,
      role: "lyricist" as const,
    })),
  ];
}

/** One tag as a source file wrote it; a tag with several values appears once per value. */
export const RawSourceTagSchema = z.object({
  /** The tag format, such as `id3v2` or `vorbis`. */
  format: z.string().min(1),
  key: z.string(),
  /** What tells apart tags that share a key, such as an ID3v2 `TXXX` description. */
  description: z.string().optional(),
  language: z.string().optional(),
  value: z.string(),
});

export type RawSourceTag = z.infer<typeof RawSourceTagSchema>;

export const TransformCommandSchema = z
  .object({
    schemaVersion: z.literal(1),
    idempotencyKey: z.string().min(16).max(256),
    userId: UserIdSchema,
    jobId: JobIdSchema,
    itemId: JobItemIdSchema,
    sourceFileId: SourceFileIdSchema,
    sourceObjectKey: z.string().min(1).max(OBJECT_KEY_MAX_LENGTH),
    /** What the upload declared, if anything; the transcoder measures the source either way. */
    expectedSourceSha256: Sha256Schema.optional(),
    // Local commands are claimed by a client-side transcoder and must never reach Containers.
    executor: z.enum(["cloud", "local"]).default("cloud"),
    /** When true, the transcoder returns any embedded CUE sheet instead of encoding immediately. */
    allowEmbeddedCue: z.boolean().default(false),
    artifacts: z.array(
      z.object({
        artifactId: ArtifactIdSchema,
        variantId: z.union([AudioVariantIdSchema, ImageVariantIdSchema]),
        destinationObjectKey: z.string().min(1).max(OBJECT_KEY_MAX_LENGTH),
        optional: z.boolean().default(false),
        spec: TransformSpecSchema,
      }),
    ),
    ingestPlan: z
      .object({
        useSourceMetadata: z.boolean().default(false),
        targetAlbumId: AlbumIdSchema.optional(),
        discNumber: z.int().positive().optional(),
        // Artists are named, not identified: the library matches each name to an artist when it
        // imports the result, so ingests planned side by side cannot create one name twice.
        album: z.object({
          id: AlbumIdSchema,
          title: z.string().trim().min(1).max(TEXT_MAX_LENGTH),
          // The first artist is the primary one.
          artistNames: z.array(IngestArtistNameSchema).min(1),
        }),
        // The catalog number of the disc the tracks land on: a CUE sheet's CATALOG.
        discCatalog: z.string().trim().min(1).max(CATALOG_MAX_LENGTH).nullable().default(null),
        tracks: z.array(
          z.object({
            id: TrackIdSchema,
            title: z.string().trim().min(1).max(TEXT_MAX_LENGTH),
            artistNames: z.array(IngestArtistNameSchema).min(1),
            trackNumber: z.int().nonnegative(),
            discNumber: z.int().positive(),
            durationMs: z.int().nonnegative(),
            artifactIds: z.array(ArtifactIdSchema).min(1),
            genre: z.string().trim().max(GENRE_MAX_LENGTH).nullable().default(null),
            releaseDate: ReleaseDateSchema.nullable().default(null),
            comment: z.string().max(LONG_TEXT_MAX_LENGTH).nullable().default(null),
            /** From a file beside the audio, which goes before those its tags have. */
            lyrics: z.string().max(LYRICS_MAX_LENGTH).optional(),
            isrc: z.string().trim().max(ISRC_MAX_LENGTH).nullable().default(null),
            contributors: z.array(IngestContributorSchema).max(LIMITS.credits).default([]),
            cueFlags: z.array(z.string().trim().min(1).max(CUE_FLAG_MAX_LENGTH)).default([]),
            pregapFrames: z.int().nonnegative().nullable().default(null),
            postgapFrames: z.int().nonnegative().nullable().default(null),
          }),
        ),
      })
      .optional(),
    /**
     * Room for the pictures an audio file embeds, and how they are rendered. Each one the file has
     * becomes an image, stored as a source file of its own; see `embeddedPicturePlan`.
     */
    embeddedPictures: z
      .object({
        limit: z.int().nonnegative().max(LIMITS.embeddedPictures),
        format: ImageTransformSpecSchema.shape.format,
        quality: z.int().min(1).max(100),
        widths: z.array(z.int().positive().max(LIMITS.imageWidth)).min(1).max(8),
      })
      .optional(),
    imageIngestPlan: z
      .object({
        imageId: ImageIdSchema,
        artifactIds: z.array(ArtifactIdSchema).min(1).optional(),
        owner: ImageOwnerSchema.optional(),
        name: z.string().trim().min(1).max(TEXT_MAX_LENGTH),
        role: ImageRoleSchema.nullable().default(null),
      })
      .optional(),
    /** Renders an image the library has again from its original; the new variants replace its old ones. */
    imageRefreshPlan: z
      .object({
        imageId: ImageIdSchema,
      })
      .optional(),
    /** Re-measures source metadata, image placeholders, or audio analysis without re-encoding. */
    inspectPlan: z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("image"),
          imageId: ImageIdSchema,
        }),
        z.object({
          kind: z.literal("audio"),
          tracks: z
            .array(
              z.object({
                trackId: TrackIdSchema,
                cueRange: FrameCueRangeSchema.nullable().default(null),
              }),
            )
            .min(1)
            .max(LIMITS.inspectRanges),
        }),
      ])
      .optional(),
  })
  .refine(
    (command) => command.artifacts.length > 0 || command.inspectPlan !== undefined,
    "Transform command requires at least one artifact or an inspectPlan",
  );

export const TransformQueueMessageSchema = TransformCommandSchema;

export const TransformRequestSchema = TransformCommandSchema;

export const TransformResultSchema = z.object({
  schemaVersion: z.literal(1),
  idempotencyKey: z.string().min(16).max(256),
  jobId: JobIdSchema,
  itemId: JobItemIdSchema,
  // Lyrics go to the track alone: its `sourceTags` would only repeat them.
  sourceMetadata: SourceTagsSchema.extend({
    lyrics: z.string().max(LYRICS_MAX_LENGTH).optional(),
  }).optional(),
  rawSourceTags: z.array(RawSourceTagSchema).optional(),
  /** The source file as the transcoder read it; stored with it once its ingest succeeds. */
  source: z.object({
    byteSize: ByteSizeSchema,
    sha256: Sha256Schema,
    crc32: Crc32Schema,
    audio: SourceAudioInfoSchema.optional(),
    image: SourceImageInfoSchema.optional(),
  }),
  /** The embedded pictures outputs were made from. */
  pictures: z
    .array(
      z.object({
        picture: z
          .int()
          .nonnegative()
          .max(LIMITS.embeddedPictures - 1),
        sha256: Sha256Schema,
        mediaType: z.string().trim().min(1).max(MEDIA_TYPE_MAX_LENGTH),
        kind: z.string().trim().min(1).max(64).nullable(),
        image: SourceImageInfoSchema.optional(),
      }),
    )
    .max(LIMITS.embeddedPictures)
    .optional(),
  /** Pictures the file embeds beyond those it was planned for. */
  skippedPictures: z.int().nonnegative().optional(),
  artifacts: z.array(
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("ready"),
        artifactId: ArtifactIdSchema,
        objectKey: z.string().max(OBJECT_KEY_MAX_LENGTH),
        byteSize: ByteSizeSchema,
        sha256: Sha256Schema,
        crc32: Crc32Schema,
        durationMs: z.int().nonnegative().optional(),
        width: z.int().positive().optional(),
        height: z.int().positive().optional(),
        palette: ImagePaletteSchema.optional(),
        placeholder: ImagePlaceholderSchema.optional(),
        analysis: AudioAnalysisSchema.optional(),
      }),
      z.object({
        outcome: z.literal("failed"),
        artifactId: ArtifactIdSchema,
        code: z.string().min(1).max(ERROR_CODE_MAX_LENGTH),
        message: z.string().min(1).max(ERROR_MESSAGE_MAX_LENGTH),
        retryable: z.boolean(),
      }),
      z.object({
        outcome: z.literal("discarded"),
        artifactId: ArtifactIdSchema,
        code: z.string().min(1).max(ERROR_CODE_MAX_LENGTH),
        message: z.string().min(1).max(ERROR_MESSAGE_MAX_LENGTH),
      }),
    ]),
  ),
});

export const EmbeddedCueResolutionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("ignore"),
  }),
  z.object({
    mode: z.literal("encoding"),
    encoding: CueTextEncodingSchema,
  }),
]);

export const RetryJobRequestSchema = z.object({
  itemId: JobItemIdSchema.optional(),
  embeddedCue: EmbeddedCueResolutionSchema.optional(),
});

export type EmbeddedCueResolution = z.infer<typeof EmbeddedCueResolutionSchema>;
export type RetryJobRequest = z.infer<typeof RetryJobRequestSchema>;
export type CreateUploadRequest = z.infer<typeof CreateUploadRequestSchema>;
export type CreateUploadResponse = z.infer<typeof CreateUploadResponseSchema>;
export type TransformCommand = z.infer<typeof TransformCommandSchema>;
export type TransformQueueMessage = TransformCommand;
export type TransformRequest = TransformCommand;
export type TransformResult = z.infer<typeof TransformResultSchema>;

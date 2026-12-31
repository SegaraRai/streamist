import { z } from "zod";

import { LIMITS } from "../limits.ts";
import { DEFAULT_LOCALE } from "../locale.ts";
import { SourceFileKindSchema } from "../media/upload-formats.ts";
import {
  AlbumIdSchema,
  ArtistIdSchema,
  AttachmentIdSchema,
  AudioVariantIdSchema,
  ByteSizeSchema,
  Crc32Schema,
  DescriptionSchema,
  ImageIdSchema,
  ImageVariantIdSchema,
  LanguageTagSchema,
  NonEmptyTextSchema,
  PlaylistEntryIdSchema,
  PlaylistIdSchema,
  RevisionSchema,
  Sha256Schema,
  SourceFileIdSchema,
  SourceIdSchema,
  TagIdSchema,
  TimestampSchema,
  TrackIdSchema,
  UserIdSchema,
} from "../primitives.ts";
import {
  CUE_FLAG_MAX_LENGTH,
  FILENAME_MAX_LENGTH,
  GENRE_MAX_LENGTH,
  ISRC_MAX_LENGTH,
  LONG_TEXT_MAX_LENGTH,
  LYRICS_MAX_LENGTH,
  MEDIA_TYPE_MAX_LENGTH,
  OBJECT_KEY_MAX_LENGTH,
  TAG_NAME_MAX_LENGTH,
  TEXT_MAX_LENGTH,
  USERNAME_MAX_LENGTH,
} from "../text/text.ts";
import { PrimaryArtistCreditsSchema } from "./credits.ts";

/** Maximum zero-based CUE `FILE` index; matches the database check constraint. */
export const MAX_CUE_FILE_INDEX = 999;

export const MAX_TAGS_PER_ITEM = 64;

/** Maximum number of palette swatches extracted from an image by the transcoder. */
export const MAX_PALETTE_SWATCHES = 12;

/** Normalizes a tag name (NFKC, trimmed, lowercased) for case- and width-insensitive uniqueness checks. */
export function tagNameKey(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

const recordMetadata = {
  revision: RevisionSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
};

const ownedRecordMetadata = {
  userId: UserIdSchema,
  ...recordMetadata,
};

export const UserSchema = z.object({
  id: UserIdSchema,
  username: z.string().trim().min(1).max(USERNAME_MAX_LENGTH),
  displayName: NonEmptyTextSchema,
  /** Resolved UI language tag for the current device. */
  locale: z.string().min(2).max(32).default(DEFAULT_LOCALE),
  /** Account locale preference: a language tag or `"auto"`. */
  localeSetting: z.string().min(2).max(32),
  ...recordMetadata,
});

export type User = z.infer<typeof UserSchema>;

export const ArtistSchema = z.object({
  aliases: z.array(NonEmptyTextSchema).default([]),
  id: ArtistIdSchema,
  name: NonEmptyTextSchema,
  sortName: z.string().trim().max(TEXT_MAX_LENGTH).nullable().default(null),
  /** Explicit BCP 47 language tag for the artist's names, or null for automatic detection. */
  nameLanguage: LanguageTagSchema.nullable().default(null),
  description: DescriptionSchema,
  ...ownedRecordMetadata,
});

export type Artist = z.infer<typeof ArtistSchema>;

const TagNameSchema = z.string().trim().min(1).max(TAG_NAME_MAX_LENGTH);

/** Tag IDs assigned to an album or track: unique, in the order the user added them. */
export const TagIdsSchema = z
  .array(TagIdSchema)
  .max(MAX_TAGS_PER_ITEM)
  .refine((ids) => new Set(ids).size === ids.length, "Duplicate tag");

export const TagSchema = z.object({
  id: TagIdSchema,
  name: TagNameSchema,
  ...ownedRecordMetadata,
});

export type Tag = z.infer<typeof TagSchema>;

/** Partial date with year, month, or day precision; unspecified components are stored as `01`. */
export const ReleaseDateSchema = z.object({
  value: z.iso
    .date()
    .describe(
      "YYYY-MM-DD; write 01 for the parts beyond precision, such as 1999-01-01 for a year.",
    ),
  precision: z.enum(["year", "month", "day"]),
});

export type ReleaseDate = z.infer<typeof ReleaseDateSchema>;

export const AlbumDiscSchema = z.object({
  discNumber: z.int().positive(),
  title: NonEmptyTextSchema.nullable().default(null),
  catalog: NonEmptyTextSchema.nullable().default(null),
});

export type AlbumDisc = z.infer<typeof AlbumDiscSchema>;

/** Creates a schema for album disc arrays enforcing unique `discNumber` values. */
export const discsOf = <Disc extends z.ZodType<{ discNumber: number }>>(disc: Disc) =>
  z
    .array(disc)
    .refine(
      (discs) => new Set(discs.map(({ discNumber }) => discNumber)).size === discs.length,
      "Duplicate disc",
    );

export const AlbumSchema = z.object({
  releaseDate: ReleaseDateSchema.nullable().default(null),
  discs: discsOf(AlbumDiscSchema).default([]),
  id: AlbumIdSchema,
  title: NonEmptyTextSchema,
  sortTitle: z.string().trim().max(TEXT_MAX_LENGTH).nullable().default(null),
  /** Explicit BCP 47 language tag for the album's titles, or null for automatic detection. */
  titleLanguage: LanguageTagSchema.nullable().default(null),
  description: DescriptionSchema,
  credits: PrimaryArtistCreditsSchema,
  tagIds: TagIdsSchema.default([]),
  ...ownedRecordMetadata,
});

export type Album = z.infer<typeof AlbumSchema>;

export const FrameCueRangeSchema = z
  .object({
    trackNumber: z.int().positive().max(LIMITS.trackNumber),
    startFrame: z.int().nonnegative(),
    endFrame: z.int().positive().nullable(),
    prependSilenceFrames: z.int().nonnegative().default(0),
    appendSilenceFrames: z.int().nonnegative().default(0),
  })
  .refine(
    (range) => range.endFrame === null || range.endFrame > range.startFrame,
    "Invalid cue range",
  );

export type FrameCueRange = z.infer<typeof FrameCueRangeSchema>;

const SourceTagNamesSchema = z
  .array(z.string().trim().min(1).max(TEXT_MAX_LENGTH))
  .min(2)
  .max(100)
  .optional();

/**
 * Structured metadata tags extracted from a source file; keys are omitted when absent.
 * Plural keys appear only when the file contained multiple values, with the singular key holding the first.
 */
export const SourceTagsSchema = z.object({
  title: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  album: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  artist: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  albumArtist: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  trackNumber: z.int().nonnegative().max(LIMITS.trackNumber).optional(),
  discNumber: z.int().positive().max(LIMITS.trackNumber).optional(),
  genre: z.string().trim().min(1).max(GENRE_MAX_LENGTH).optional(),
  releaseDate: ReleaseDateSchema.optional(),
  comment: z.string().max(LONG_TEXT_MAX_LENGTH).optional(),
  isrc: z.string().trim().min(1).max(ISRC_MAX_LENGTH).optional(),
  songwriter: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  composer: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  lyricist: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
  artists: SourceTagNamesSchema,
  albumArtists: SourceTagNamesSchema,
  songwriters: SourceTagNamesSchema,
  composers: SourceTagNamesSchema,
  lyricists: SourceTagNamesSchema,
  bpm: z.number().positive().optional(),
});

export const TrackSchema = z.object({
  id: TrackIdSchema,
  title: NonEmptyTextSchema,
  sortTitle: z.string().trim().max(TEXT_MAX_LENGTH).nullable().default(null),
  /** Track-level title language override when it differs from the album's (e.g., compilations). */
  titleLanguage: LanguageTagSchema.nullable().default(null),
  albumId: AlbumIdSchema,
  credits: PrimaryArtistCreditsSchema,
  sourceFileId: SourceFileIdSchema,
  discNumber: z.int().positive().default(1),
  trackNumber: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
  comment: z.string().max(LONG_TEXT_MAX_LENGTH).nullable().default(null),
  lyrics: z.string().max(LYRICS_MAX_LENGTH).nullable().default(null),
  /** Track-level release date override when it differs from the album's; inherits the album's when null. */
  releaseDate: ReleaseDateSchema.nullable().default(null),
  genre: z.string().trim().max(GENRE_MAX_LENGTH).nullable().default(null),
  bpm: z.number().positive().nullable().default(null),
  isrc: z.string().trim().max(ISRC_MAX_LENGTH).nullable().default(null),
  cueRange: FrameCueRangeSchema.nullable().default(null),
  sourceTags: SourceTagsSchema.nullable().default(null),
  cueFlags: z.array(z.string().trim().min(1).max(CUE_FLAG_MAX_LENGTH)).default([]),
  pregapFrames: z.int().nonnegative().nullable().default(null),
  postgapFrames: z.int().nonnegative().nullable().default(null),
  tagIds: TagIdsSchema.default([]),
  ...ownedRecordMetadata,
});

export type Track = z.infer<typeof TrackSchema>;

/** One appearance of a track in a playlist; a track may appear more than once. */
const PlaylistEntrySchema = z.object({
  id: PlaylistEntryIdSchema,
  trackId: TrackIdSchema,
});

export type PlaylistEntry = z.infer<typeof PlaylistEntrySchema>;

export const PlaylistSchema = z.object({
  id: PlaylistIdSchema,
  title: NonEmptyTextSchema,
  description: DescriptionSchema,
  entries: z
    .array(PlaylistEntrySchema)
    .max(LIMITS.playlistTracks)
    .refine(
      (entries) => new Set(entries.map(({ id }) => id)).size === entries.length,
      "Duplicate playlist entry",
    )
    .default([]),
  ...ownedRecordMetadata,
});

export type Playlist = z.infer<typeof PlaylistSchema>;

const ImagePaletteSwatchSchema = z.object({
  hex: z.string().regex(/^#[\da-f]{6}$/u),
  population: z.number().min(0).max(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  lightness: z.number().min(0).max(1),
  chroma: z.number().min(0).max(0.5),
  hue: z.number().min(0).max(360),
});

export const ImagePaletteSchema = z.object({
  algorithm: z.literal("oklab-kmeans-v1"),
  dominant: z.string().regex(/^#[\da-f]{6}$/u),
  accent: z.string().regex(/^#[\da-f]{6}$/u),
  swatches: z.array(ImagePaletteSwatchSchema).min(1).max(MAX_PALETTE_SWATCHES),
});

export type ImagePalette = z.infer<typeof ImagePaletteSchema>;

/** Compact spatial placeholder (`v1:<54-char base64url>` Oklab DCT hash). */
export const ImagePlaceholderSchema = z.string().regex(/^v1:[A-Za-z0-9_-]{54}$/u);

export const ImageOwnerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("album"),
    id: AlbumIdSchema,
  }),
  z.object({
    type: z.literal("artist"),
    id: ArtistIdSchema,
  }),
  z.object({
    type: z.literal("playlist"),
    id: PlaylistIdSchema,
  }),
]);

export const ImageRoleSchema = z.enum(["artwork", "heroBackground"]);

export const ImageSchema = z
  .object({
    id: ImageIdSchema,
    name: NonEmptyTextSchema,
    owner: ImageOwnerSchema,
    role: ImageRoleSchema.nullable().default(null),
    sourceFileId: SourceFileIdSchema,
    width: z.int().positive(),
    height: z.int().positive(),
    palette: ImagePaletteSchema,
    placeholder: ImagePlaceholderSchema.nullable().optional(),
    ...ownedRecordMetadata,
  })
  .superRefine((image, context) => {
    if (image.role === "heroBackground" && image.owner.type !== "artist") {
      context.addIssue({
        code: "custom",
        path: ["role"],
        message: "heroBackground is only valid for artist images",
      });
    }
  });

export type Image = z.infer<typeof ImageSchema>;

/** Supplemental file attached unmodified to an album (e.g., rip log or PDF booklet). */
export const AttachmentSchema = z.object({
  id: AttachmentIdSchema,
  /** Display and download filename, including extension. */
  name: NonEmptyTextSchema,
  albumId: AlbumIdSchema,
  sourceFileId: SourceFileIdSchema,
  ...ownedRecordMetadata,
});

export type Attachment = z.infer<typeof AttachmentSchema>;

export const SourceSchema = z.object({
  id: SourceIdSchema,
  kind: z.enum(["upload", "import", "migration"]),
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH).nullable().default(null),
  ...ownedRecordMetadata,
});

export type Source = z.infer<typeof SourceSchema>;

/** Technical properties measured from an audio source file. */
export const SourceAudioInfoSchema = z.object({
  codec: z.string().trim().min(1).max(64),
  lossless: z.boolean(),
  sampleRate: z.int().positive(),
  bitDepth: z.int().positive().max(64).nullable().optional(),
  channels: z.int().positive().max(64),
  bitrateKbps: z.int().nonnegative().nullable().optional(),
});

export type SourceAudioInfo = z.infer<typeof SourceAudioInfoSchema>;

/** Technical properties measured from an image source file (after EXIF orientation). */
export const SourceImageInfoSchema = z.object({
  width: z.int().positive(),
  height: z.int().positive(),
  format: z.string().trim().min(1).max(64),
  bitDepth: z.int().positive().max(64),
  colorFormat: z.string().trim().min(1).max(32),
  colorSpace: z.string().trim().min(1).max(32),
  hasAlpha: z.boolean(),
});

export type SourceImageInfo = z.infer<typeof SourceImageInfoSchema>;

export const SourceFileSchema = z.object({
  id: SourceFileIdSchema,
  sourceId: SourceIdSchema,
  kind: SourceFileKindSchema,
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH),
  mediaType: z.string().trim().min(1).max(MEDIA_TYPE_MAX_LENGTH),
  byteSize: ByteSizeSchema,
  sha256: Sha256Schema.nullable().default(null),
  /** CRC-32 checksum; present whenever the source file has a stored object. */
  crc32: Crc32Schema.nullable().default(null),
  objectKey: z.string().min(1).max(OBJECT_KEY_MAX_LENGTH).nullable().default(null),
  parentSourceFileId: SourceFileIdSchema.nullable().default(null),
  cueSheetFileId: SourceFileIdSchema.nullable().default(null),
  cueFileIndex: z.int().nonnegative().max(MAX_CUE_FILE_INDEX).nullable().default(null),
  cueFileName: z.string().min(1).max(FILENAME_MAX_LENGTH).nullable().default(null),
  audio: SourceAudioInfoSchema.nullable().optional(),
  image: SourceImageInfoSchema.nullable().optional(),
  ...ownedRecordMetadata,
});

const variantBlobMetadata = {
  format: z.string().trim().min(1).max(64),
  mediaType: z.string().trim().min(1).max(MEDIA_TYPE_MAX_LENGTH),
  objectKey: z.string().min(1).max(OBJECT_KEY_MAX_LENGTH),
  byteSize: ByteSizeSchema,
  sha256: Sha256Schema,
  crc32: Crc32Schema,
};

export const AudioVariantSchema = z.object({
  id: AudioVariantIdSchema,
  trackId: TrackIdSchema,
  purpose: z.enum(["stream", "download"]),
  ...variantBlobMetadata,
  durationMs: z.int().nonnegative(),
  bitrateKbps: z.int().positive().max(20_000).nullable().optional(),
  ...ownedRecordMetadata,
});

export type AudioVariant = z.infer<typeof AudioVariantSchema>;

const ImageVariantSchema = z.object({
  id: ImageVariantIdSchema,
  imageId: ImageIdSchema,
  purpose: z.enum(["thumbnail", "artwork"]),
  ...variantBlobMetadata,
  width: z.int().positive(),
  height: z.int().positive(),
  ...ownedRecordMetadata,
});

export const EntitySchema = z.discriminatedUnion("entityType", [
  UserSchema.extend({ entityType: z.literal("user") }),
  ArtistSchema.extend({ entityType: z.literal("artist") }),
  AlbumSchema.extend({ entityType: z.literal("album") }),
  TrackSchema.extend({ entityType: z.literal("track") }),
  PlaylistSchema.extend({ entityType: z.literal("playlist") }),
  ImageSchema.extend({ entityType: z.literal("image") }),
  AttachmentSchema.extend({ entityType: z.literal("attachment") }),
  SourceSchema.extend({ entityType: z.literal("source") }),
  SourceFileSchema.extend({ entityType: z.literal("sourceFile") }),
  AudioVariantSchema.extend({ entityType: z.literal("audioVariant") }),
  ImageVariantSchema.extend({ entityType: z.literal("imageVariant") }),
  TagSchema.extend({ entityType: z.literal("tag") }),
]);

export type Entity = z.infer<typeof EntitySchema>;

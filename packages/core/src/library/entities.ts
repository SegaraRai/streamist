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

/** Which FILE line of a CUE sheet, counted from 0. The database checks the same. */
export const MAX_CUE_FILE_INDEX = 999;

export const MAX_TAGS_PER_ITEM = 64;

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
  /** The language to show this device, resolved from the account's setting. */
  locale: z.string().min(2).max(32).default(DEFAULT_LOCALE),
  /** The account's setting: a language, or `auto`. */
  localeSetting: z.string().min(2).max(32),
  ...recordMetadata,
});

export const ArtistSchema = z.object({
  aliases: z.array(NonEmptyTextSchema).default([]),
  id: ArtistIdSchema,
  name: NonEmptyTextSchema,
  sortName: z.string().trim().max(TEXT_MAX_LENGTH).nullable().default(null),
  /** The language its names are written in, where the user says; else it is guessed. */
  language: LanguageTagSchema.nullable().default(null),
  description: DescriptionSchema,
  ...ownedRecordMetadata,
});

export const TagNameSchema = z.string().trim().min(1).max(TAG_NAME_MAX_LENGTH);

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

/** The key two tag names collide on: NFKC-normalized and lowercased. */
export function tagNameKey(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

/** A date known to the year, month or day; the parts beyond its precision are the first. */
export const ReleaseDateSchema = z.object({
  value: z.iso
    .date()
    .describe(
      "YYYY-MM-DD; write 01 for the parts beyond precision, such as 1999-01-01 for a year.",
    ),
  precision: z.enum(["year", "month", "day"]),
});

export const AlbumDiscSchema = z.object({
  discNumber: z.int().positive(),
  title: NonEmptyTextSchema.nullable().default(null),
  catalog: NonEmptyTextSchema.nullable().default(null),
});

/** The discs of an album, no two of them with one number. */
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
  /** The language its titles are written in, where the user says; else it is guessed. */
  language: LanguageTagSchema.nullable().default(null),
  description: DescriptionSchema,
  credits: PrimaryArtistCreditsSchema,
  tagIds: TagIdsSchema.default([]),
  ...ownedRecordMetadata,
});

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
 * The tags a source file carried: a key is present only when the file had that tag. A plural key
 * is present only when the file gave several names; its singular key then holds the first.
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
  /** The language of its title where it differs from the album's, as on a compilation. */
  language: LanguageTagSchema.nullable().default(null),
  albumId: AlbumIdSchema,
  credits: PrimaryArtistCreditsSchema,
  sourceFileId: SourceFileIdSchema,
  discNumber: z.int().positive().default(1),
  trackNumber: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
  comment: z.string().max(LONG_TEXT_MAX_LENGTH).nullable().default(null),
  lyrics: z.string().max(LYRICS_MAX_LENGTH).nullable().default(null),
  /** Only when it differs from the album's, as on a compilation; see `trackReleaseDate`. */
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

/** One appearance of a track in a playlist; a track may appear more than once. */
export const PlaylistEntrySchema = z.object({
  id: PlaylistEntryIdSchema,
  trackId: TrackIdSchema,
});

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

/** The colors that the transcoder picks from an image at most. */
export const MAX_PALETTE_SWATCHES = 12;

export const ImagePaletteSwatchSchema = z.object({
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

/** Compact spatial placeholder (`v1:<54-char base64url>` Oklab DCT hash). */
export const ImagePlaceholderSchema = z.string().regex(/^v1:[A-Za-z0-9_-]{54}$/u);

export const ImageOwnerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("album"), id: AlbumIdSchema }),
  z.object({ type: z.literal("artist"), id: ArtistIdSchema }),
  z.object({ type: z.literal("playlist"), id: PlaylistIdSchema }),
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

/** A file kept with an album as it is, such as a rip log or a booklet in PDF. */
export const AttachmentSchema = z.object({
  id: AttachmentIdSchema,
  /** The name it is shown and downloaded under, extension included. */
  name: NonEmptyTextSchema,
  albumId: AlbumIdSchema,
  sourceFileId: SourceFileIdSchema,
  ...ownedRecordMetadata,
});

export const SourceSchema = z.object({
  id: SourceIdSchema,
  kind: z.enum(["upload", "import", "migration"]),
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH).nullable().default(null),
  ...ownedRecordMetadata,
});

/** Technical properties measured from an audio source file. */
export const SourceAudioInfoSchema = z.object({
  codec: z.string().trim().min(1).max(64),
  lossless: z.boolean(),
  sampleRate: z.int().positive(),
  bitDepth: z.int().positive().max(64).nullable().optional(),
  channels: z.int().positive().max(64),
  bitrateKbps: z.int().nonnegative().nullable().optional(),
});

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

export type SourceAudioInfo = z.infer<typeof SourceAudioInfoSchema>;
export type SourceImageInfo = z.infer<typeof SourceImageInfoSchema>;

export const SourceFileSchema = z.object({
  id: SourceFileIdSchema,
  sourceId: SourceIdSchema,
  kind: SourceFileKindSchema,
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH),
  mediaType: z.string().trim().min(1).max(MEDIA_TYPE_MAX_LENGTH),
  byteSize: ByteSizeSchema,
  sha256: Sha256Schema.nullable().default(null),
  /** Present whenever the file has an object. */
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

export const ImageVariantSchema = z.object({
  id: ImageVariantIdSchema,
  imageId: ImageIdSchema,
  purpose: z.enum(["thumbnail", "artwork"]),
  ...variantBlobMetadata,
  width: z.int().positive(),
  height: z.int().positive(),
  ...ownedRecordMetadata,
});

export type User = z.infer<typeof UserSchema>;
export type Artist = z.infer<typeof ArtistSchema>;
export type Album = z.infer<typeof AlbumSchema>;
export type Track = z.infer<typeof TrackSchema>;
export type Playlist = z.infer<typeof PlaylistSchema>;
export type PlaylistEntry = z.infer<typeof PlaylistEntrySchema>;
export type Image = z.infer<typeof ImageSchema>;
export type Attachment = z.infer<typeof AttachmentSchema>;
export type ImagePalette = z.infer<typeof ImagePaletteSchema>;
export type ReleaseDate = z.infer<typeof ReleaseDateSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type SourceFile = z.infer<typeof SourceFileSchema>;
export type AudioVariant = z.infer<typeof AudioVariantSchema>;
export type ImageVariant = z.infer<typeof ImageVariantSchema>;
export type Tag = z.infer<typeof TagSchema>;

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

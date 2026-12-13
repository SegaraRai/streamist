import { z } from "zod";

import {
  AlbumIdSchema,
  ArtistIdSchema,
  AudioVariantIdSchema,
  ByteSizeSchema,
  DescriptionSchema,
  ImageIdSchema,
  ImageVariantIdSchema,
  NonEmptyTextSchema,
  PlaylistIdSchema,
  RevisionSchema,
  Sha256Schema,
  SourceFileIdSchema,
  SourceIdSchema,
  TagIdSchema,
  TimestampSchema,
  TrackIdSchema,
  UserIdSchema,
} from "./primitives.ts";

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
  username: z.string().trim().min(1).max(64),
  displayName: NonEmptyTextSchema,
  locale: z.string().min(2).max(32).default("ja-JP"),
  closedAt: TimestampSchema.nullable().default(null),
  ...recordMetadata,
});

export const ArtistCreditSchema = z.object({
  artistId: ArtistIdSchema,
  creditedAs: NonEmptyTextSchema.optional(),
  joinPhrase: z.string().optional(),
  role: z.string().trim().min(1).max(128).default("primary"),
});

export const ArtistSchema = z.object({
  aliases: z.array(NonEmptyTextSchema).optional(),
  id: ArtistIdSchema,
  name: NonEmptyTextSchema,
  sortName: z.string().trim().max(512).nullable().default(null),
  description: DescriptionSchema,
  ...ownedRecordMetadata,
});

export const TAG_NAME_MAX_LENGTH = 64;
export const MAX_TAGS_PER_ITEM = 64;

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

export const ReleaseDateSchema = z.object({
  value: z.iso.date(),
  precision: z.enum(["year", "month", "day"]),
  displayText: z.string().max(128).nullable().default(null),
});

export const AlbumSchema = z.object({
  releaseDate: ReleaseDateSchema.nullable().optional(),
  discs: z
    .array(
      z.object({
        discNumber: z.int().positive(),
        title: NonEmptyTextSchema.optional(),
        catalog: NonEmptyTextSchema.optional(),
      }),
    )
    .refine(
      (discs) => new Set(discs.map((d) => d.discNumber)).size === discs.length,
      "Duplicate disc",
    )
    .optional(),
  id: AlbumIdSchema,
  title: NonEmptyTextSchema,
  sortTitle: z.string().trim().max(512).nullable().default(null),
  description: DescriptionSchema,
  primaryArtistId: ArtistIdSchema,
  credits: z.array(ArtistCreditSchema).default([]),
  replayGainDb: z.number().finite().nullable().default(null),
  replayPeak: z.number().finite().nonnegative().nullable().default(null),
  catalog: z.string().trim().max(128).nullable().default(null),
  songwriter: z.string().trim().max(512).nullable().default(null),
  tagIds: TagIdsSchema.default([]),
  ...ownedRecordMetadata,
});

export const FrameCueRangeSchema = z
  .object({
    trackNumber: z.int().positive().max(999),
    startFrame: z.int().nonnegative(),
    endFrame: z.int().positive().nullable(),
    timeBase: z.literal(75).default(75),
    prependSilenceFrames: z.int().nonnegative().default(0),
    appendSilenceFrames: z.int().nonnegative().default(0),
  })
  .refine(
    (range) => range.endFrame === null || range.endFrame > range.startFrame,
    "Invalid cue range",
  );

export const SourceTagsSchema = z.object({
  title: z.string().trim().min(1).max(512).optional(),
  album: z.string().trim().min(1).max(512).optional(),
  artist: z.string().trim().min(1).max(512).optional(),
  albumArtist: z.string().trim().min(1).max(512).optional(),
  trackNumber: z.int().nonnegative().max(999).optional(),
  discNumber: z.int().positive().max(999).optional(),
  genre: z.string().trim().min(1).max(256).optional(),
  releaseDate: z.iso.date().optional(),
  comment: z.string().max(20_000).optional(),
  isrc: z.string().trim().min(1).max(128).optional(),
  songwriter: z.string().trim().min(1).max(512).optional(),
});

export const TrackSchema = z.object({
  id: TrackIdSchema,
  title: NonEmptyTextSchema,
  sortTitle: z.string().trim().max(512).nullable().default(null),
  albumId: AlbumIdSchema,
  primaryArtistId: ArtistIdSchema,
  credits: z.array(ArtistCreditSchema).default([]),
  sourceFileId: SourceFileIdSchema,
  audioVariantIds: z.array(AudioVariantIdSchema).default([]),
  discNumber: z.int().positive().default(1),
  trackNumber: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
  comment: z.string().max(20_000).nullable().default(null),
  lyrics: z.string().max(200_000).nullable().default(null),
  releaseDate: ReleaseDateSchema.nullable().default(null),
  genre: z.string().trim().max(256).nullable().default(null),
  bpm: z.number().positive().finite().nullable().default(null),
  sensitive: z.boolean().default(false),
  replayGainDb: z.number().finite().nullable().default(null),
  replayPeak: z.number().finite().nonnegative().nullable().default(null),
  isrc: z.string().trim().max(128).nullable().default(null),
  songwriter: z.string().trim().max(512).nullable().default(null),
  cueRange: FrameCueRangeSchema.nullable().optional(),
  sourceTags: SourceTagsSchema.optional(),
  cueFlags: z.array(z.string().trim().min(1).max(64)).default([]),
  pregapFrames: z.int().nonnegative().nullable().default(null),
  postgapFrames: z.int().nonnegative().nullable().default(null),
  cueGapPolicy: z.literal("appendToPrevious").default("appendToPrevious"),
  tagIds: TagIdsSchema.default([]),
  ...ownedRecordMetadata,
});

export const PlaylistSchema = z.object({
  id: PlaylistIdSchema,
  title: NonEmptyTextSchema,
  description: DescriptionSchema,
  trackIds: z.array(TrackIdSchema).default([]),
  ...ownedRecordMetadata,
});

export const ImagePaletteSwatchSchema = z.object({
  hex: z.string().regex(/^#[\da-f]{6}$/u),
  population: z.number().finite().min(0).max(1),
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  lightness: z.number().finite().min(0).max(1),
  chroma: z.number().finite().min(0).max(0.5),
  hue: z.number().finite().min(0).max(360),
});

export const ImagePaletteSchema = z.object({
  algorithm: z.literal("oklab-kmeans-v1"),
  dominant: z.string().regex(/^#[\da-f]{6}$/u),
  accent: z.string().regex(/^#[\da-f]{6}$/u),
  swatches: z.array(ImagePaletteSwatchSchema).min(1).max(12),
});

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

export const SourceSchema = z.object({
  id: SourceIdSchema,
  kind: z.enum(["upload", "import", "migration"]),
  filename: z.string().trim().min(1).max(1024).nullable().default(null),
  fileIds: z.array(SourceFileIdSchema).default([]),
  ...ownedRecordMetadata,
});

export const SourceFileKindSchema = z.enum(["audio", "image", "cueSheet", "supplemental"]);

export type SourceFileKind = z.infer<typeof SourceFileKindSchema>;

export const SourceFileSchema = z.object({
  id: SourceFileIdSchema,
  sourceId: SourceIdSchema,
  kind: SourceFileKindSchema,
  filename: z.string().trim().min(1).max(1024),
  mediaType: z.string().trim().min(1).max(255),
  byteSize: ByteSizeSchema,
  sha256: Sha256Schema.nullable().default(null),
  objectKey: z.string().min(1).max(2048).nullable().default(null),
  parentSourceFileId: SourceFileIdSchema.nullable().default(null),
  cueSheetFileId: SourceFileIdSchema.nullable().default(null),
  cueFileIndex: z.int().nonnegative().max(999).nullable().default(null),
  cueFileName: z.string().min(1).max(1024).nullable().default(null),
  ...ownedRecordMetadata,
});

const variantBlobMetadata = {
  format: z.string().trim().min(1).max(64),
  mediaType: z.string().trim().min(1).max(255),
  objectKey: z.string().min(1).max(2048),
  byteSize: ByteSizeSchema,
  sha256: Sha256Schema,
};

export const AudioVariantSchema = z.object({
  id: AudioVariantIdSchema,
  trackId: TrackIdSchema,
  purpose: z.enum(["stream", "download"]),
  ...variantBlobMetadata,
  durationMs: z.int().nonnegative(),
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
export type Image = z.infer<typeof ImageSchema>;
export type ImagePalette = z.infer<typeof ImagePaletteSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type SourceFile = z.infer<typeof SourceFileSchema>;
export type AudioVariant = z.infer<typeof AudioVariantSchema>;
export type ImageVariant = z.infer<typeof ImageVariantSchema>;
export type Tag = z.infer<typeof TagSchema>;

export const EntitySchema = z
  .discriminatedUnion("entityType", [
    UserSchema.extend({ entityType: z.literal("user") }),
    ArtistSchema.extend({ entityType: z.literal("artist") }),
    AlbumSchema.extend({ entityType: z.literal("album") }),
    TrackSchema.extend({ entityType: z.literal("track") }),
    PlaylistSchema.extend({ entityType: z.literal("playlist") }),
    ImageSchema.extend({ entityType: z.literal("image") }),
    SourceSchema.extend({ entityType: z.literal("source") }),
    SourceFileSchema.extend({ entityType: z.literal("sourceFile") }),
    AudioVariantSchema.extend({ entityType: z.literal("audioVariant") }),
    ImageVariantSchema.extend({ entityType: z.literal("imageVariant") }),
    TagSchema.extend({ entityType: z.literal("tag") }),
  ])
  .transform((entity) => {
    if (entity.entityType === "album" || entity.entityType === "track") {
      const first = entity.credits.find((c) => c.role === "primary");
      if (first) {
        entity.primaryArtistId = first.artistId;
      } else {
        entity.credits.unshift({
          artistId: entity.primaryArtistId,
          role: "primary",
        });
      }
    }
    return entity;
  });

export type Entity = z.infer<typeof EntitySchema>;

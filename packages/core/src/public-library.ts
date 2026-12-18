import { z } from "zod";

import { AlbumAnalysisSummarySchema, TrackAnalysisSummarySchema } from "./audio-analysis.ts";
import {
  AlbumSchema,
  ArtistSchema,
  ImageSchema,
  ImagePaletteSchema,
  AudioVariantSchema,
  PlaylistSchema,
  SourceAudioInfoSchema,
  SourceFileKindSchema,
  SourceImageInfoSchema,
  TagSchema,
  TrackSchema,
} from "./entities.ts";
import { ByteSizeSchema, RevisionSchema, TimestampSchema } from "./primitives.ts";

const publicMediaLocator = z
  .string()
  .max(4096)
  .refine((value) => {
    if (value.startsWith("/media/")) {
      return true;
    }
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.pathname.startsWith("/media/");
    } catch {
      return false;
    }
  }, "Expected a public media path or HTTPS media URL");

export const PublicArtworkSchema = z.object({
  src: publicMediaLocator,
  sources: z
    .array(
      z.object({
        src: publicMediaLocator,
        width: z.int().positive(),
      }),
    )
    .max(20),
  width: z.int().positive(),
  height: z.int().positive(),
  palette: ImagePaletteSchema,
});

export const PublicSourceFileSchema = z.object({
  filename: z.string().trim().min(1).max(1024),
  mediaType: z.string().trim().min(1).max(255),
  byteSize: ByteSizeSchema,
  kind: SourceFileKindSchema,
  downloadPath: publicMediaLocator.nullable(),
  audio: SourceAudioInfoSchema.nullable().optional(),
  image: SourceImageInfoSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export const PublicAudioVariantSchema = AudioVariantSchema.pick({
  purpose: true,
  format: true,
  mediaType: true,
  byteSize: true,
  durationMs: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  path: publicMediaLocator,
});

const publicRecord = {
  revision: RevisionSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
};

export const PublicArtistSchema = ArtistSchema.omit({
  userId: true,
}).extend({
  artwork: PublicArtworkSchema.nullable(),
  heroBackground: PublicArtworkSchema.nullable(),
});

export const PublicAlbumSchema = AlbumSchema.omit({
  userId: true,
}).extend({
  artwork: PublicArtworkSchema.nullable(),
  analysis: AlbumAnalysisSummarySchema,
});

export const PublicPlaylistSchema = PlaylistSchema.omit({
  userId: true,
}).extend({
  artwork: PublicArtworkSchema.nullable(),
});

export const PublicImageSchema = z.object({
  id: ImageSchema.shape.id,
  name: ImageSchema.shape.name,
  owner: ImageSchema.shape.owner,
  role: ImageSchema.shape.role,
  width: ImageSchema.shape.width,
  height: ImageSchema.shape.height,
  palette: ImageSchema.shape.palette,
  revision: ImageSchema.shape.revision,
  createdAt: ImageSchema.shape.createdAt,
  updatedAt: ImageSchema.shape.updatedAt,
  preview: PublicArtworkSchema,
  /** The original uploaded image file, when it is still stored. */
  downloadPath: publicMediaLocator.nullable().default(null),
  /** Original image properties measured when ingested or refreshed. */
  sourceInfo: SourceImageInfoSchema.nullable().optional(),
});

/**
 * Long track text that the snapshot leaves out; clients read it per track when they show or edit
 * it.
 */
export const TrackDetailsSchema = TrackSchema.pick({
  id: true,
  comment: true,
  lyrics: true,
  sourceTags: true,
  revision: true,
});

export type TrackDetails = z.infer<typeof TrackDetailsSchema>;

export const PublicTrackSchema = TrackSchema.omit({
  userId: true,
  sourceFileId: true,
  comment: true,
  lyrics: true,
  sourceTags: true,
}).extend({
  sourceFile: PublicSourceFileSchema.nullable(),
  variants: z.array(PublicAudioVariantSchema),
  analysis: TrackAnalysisSummarySchema,
  ...publicRecord,
});

export const PublicTagSchema = TagSchema.omit({ userId: true });

export const PublicLibraryEntitySchema = z.discriminatedUnion("entityType", [
  PublicArtistSchema.extend({ entityType: z.literal("artist") }),
  PublicAlbumSchema.extend({ entityType: z.literal("album") }),
  PublicTrackSchema.extend({ entityType: z.literal("track") }),
  PublicPlaylistSchema.extend({ entityType: z.literal("playlist") }),
  PublicImageSchema.extend({ entityType: z.literal("image") }),
  PublicTagSchema.extend({ entityType: z.literal("tag") }),
]);

export type PublicLibraryEntity = z.infer<typeof PublicLibraryEntitySchema>;

export type PublicLibraryTrack = z.infer<typeof PublicTrackSchema>;

export type PublicTag = z.infer<typeof PublicTagSchema>;

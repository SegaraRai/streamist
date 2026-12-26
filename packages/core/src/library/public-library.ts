import { z } from "zod";

import { AlbumAnalysisSummarySchema, TrackAnalysisSummarySchema } from "../media/audio-analysis.ts";
import { isStreamingMediaType } from "../media/media-types.ts";
import { SourceFileKindSchema } from "../media/upload-formats.ts";
import { ByteSizeSchema, RevisionSchema, TimestampSchema } from "../primitives.ts";
import { FILENAME_MAX_LENGTH, MEDIA_TYPE_MAX_LENGTH } from "../text/text.ts";
import {
  AlbumSchema,
  ArtistSchema,
  AttachmentSchema,
  AudioVariantSchema,
  ImagePaletteSchema,
  ImagePlaceholderSchema,
  ImageSchema,
  PlaylistSchema,
  SourceAudioInfoSchema,
  SourceImageInfoSchema,
  TagSchema,
  TrackSchema,
} from "./entities.ts";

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

export const PublicArtworkRenditionSchema = z.object({
  src: publicMediaLocator,
  width: z.int().positive(),
  height: z.int().positive(),
});

export const PublicArtworkSchema = z.object({
  id: ImageSchema.shape.id,
  sources: z.array(PublicArtworkRenditionSchema).min(1).max(20),
  width: z.int().positive(),
  height: z.int().positive(),
  palette: ImagePaletteSchema,
  placeholder: ImagePlaceholderSchema.nullable().optional(),
});

export type PublicArtworkRendition = z.infer<typeof PublicArtworkRenditionSchema>;
export type PublicArtwork = z.infer<typeof PublicArtworkSchema>;

/** The widest rendition available, e.g. for encoded exports. */
export function largestArtworkSource<T extends { width: number }>(
  sources: readonly T[],
): T | undefined {
  let best: T | undefined;
  for (const source of sources) {
    if (!best || source.width > best.width) {
      best = source;
    }
  }
  return best;
}

/**
 * Renditions up to `maxWidth`, smallest width first. Falls back to the smallest available
 * rendition if every rendition is wider than `maxWidth`.
 */
export function artworkSourcesUpTo<T extends { width: number }>(
  sources: readonly T[],
  maxWidth: number,
): T[] {
  if (sources.length === 0) {
    return [];
  }
  const ordered = sources.toSorted((left, right) => left.width - right.width);
  const within = ordered.filter(({ width }) => width <= maxWidth);
  return within.length > 0 ? within : [ordered[0]!];
}

/**
 * The widest rendition whose width is at most `maxWidth`, or the smallest available rendition if
 * every rendition is wider.
 */
export function pickArtworkSource<T extends { width: number }>(
  sources: readonly T[],
  maxWidth: number,
): T | undefined {
  return artworkSourcesUpTo(sources, maxWidth).at(-1);
}

/** Formats an HTML `srcset` attribute from structured renditions, optionally capped to `maxWidth`. */
export function artworkSrcset(
  sources: readonly {
    src: string;
    width: number;
  }[],
  maxWidth?: number,
): string {
  const chosen =
    maxWidth === undefined
      ? sources.toSorted((left, right) => left.width - right.width)
      : artworkSourcesUpTo(sources, maxWidth);
  return chosen.map(({ src, width }) => `${src} ${String(width)}w`).join(", ");
}

/** The CUE sheet that splits an audio file into tracks. */
export const PublicCueSheetSchema = z.object({
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH),
  byteSize: ByteSizeSchema,
  downloadPath: publicMediaLocator.nullable(),
});

export type PublicCueSheet = z.infer<typeof PublicCueSheetSchema>;

export const PublicSourceFileSchema = z.object({
  filename: z.string().trim().min(1).max(FILENAME_MAX_LENGTH),
  mediaType: z.string().trim().min(1).max(MEDIA_TYPE_MAX_LENGTH),
  byteSize: ByteSizeSchema,
  kind: SourceFileKindSchema,
  downloadPath: publicMediaLocator.nullable(),
  audio: SourceAudioInfoSchema.nullable().optional(),
  image: SourceImageInfoSchema.nullable().optional(),
  cueSheet: PublicCueSheetSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type PublicSourceFile = z.infer<typeof PublicSourceFileSchema>;

export const PublicAudioVariantSchema = AudioVariantSchema.pick({
  purpose: true,
  format: true,
  mediaType: true,
  byteSize: true,
  durationMs: true,
  bitrateKbps: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  path: publicMediaLocator,
});

export type PublicAudioVariant = z.infer<typeof PublicAudioVariantSchema>;

export type AudioVariantPreference = "low" | "high";

/** Whether a track has at least one streamable audio variant. */
export function hasPlayableAudio(track: {
  variants?: readonly { mediaType: string }[] | undefined;
}): boolean {
  return (track.variants ?? []).some(({ mediaType }) => isStreamingMediaType(mediaType));
}

/**
 * Picks the best streamable audio variant for the requested quality preference.
 * Uses `bitrateKbps` when recorded and falls back to `purpose` (`stream` vs `download`) for
 * existing variants without stored bitrates, preferring WebM Opus.
 */
export function pickAudioVariant<
  T extends {
    format: string;
    purpose: "stream" | "download";
    mediaType: string;
    bitrateKbps?: number | null | undefined;
  },
>(variants: readonly T[], preference: AudioVariantPreference): T | undefined {
  const playable = variants.filter(({ mediaType }) => isStreamingMediaType(mediaType));
  if (playable.length === 0) {
    return undefined;
  }
  const isWebmOpus = (variant: T) =>
    variant.format.toLowerCase() === "opus" && variant.mediaType.startsWith("audio/webm");
  const targetPurpose = preference === "high" ? "download" : "stream";
  const ranked = playable.toSorted((left, right) => {
    const opusOrder = Number(isWebmOpus(right)) - Number(isWebmOpus(left));
    if (opusOrder !== 0) {
      return opusOrder;
    }
    const leftRate = left.bitrateKbps ?? null;
    const rightRate = right.bitrateKbps ?? null;
    if (leftRate !== null && rightRate !== null && leftRate !== rightRate) {
      return preference === "high" ? rightRate - leftRate : leftRate - rightRate;
    }
    const purposeOrder =
      Number(right.purpose === targetPurpose) - Number(left.purpose === targetPurpose);
    if (purposeOrder !== 0) {
      return purposeOrder;
    }
    return 0;
  });
  return ranked[0];
}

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
  placeholder: ImageSchema.shape.placeholder,
  revision: ImageSchema.shape.revision,
  createdAt: ImageSchema.shape.createdAt,
  updatedAt: ImageSchema.shape.updatedAt,
  preview: PublicArtworkSchema,
  /** The original uploaded image file, when it is still stored. */
  downloadPath: publicMediaLocator.nullable().default(null),
  /** Original image properties measured when ingested or refreshed. */
  sourceInfo: SourceImageInfoSchema.nullable().optional(),
  /** The uploaded image file this image comes from; embedded artwork has none of its own. */
  sourceFile: PublicSourceFileSchema.nullable().optional(),
});

export const PublicAttachmentSchema = AttachmentSchema.omit({
  userId: true,
  sourceFileId: true,
}).extend({
  sourceFile: PublicSourceFileSchema.nullable(),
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
  PublicAttachmentSchema.extend({ entityType: z.literal("attachment") }),
  PublicTagSchema.extend({ entityType: z.literal("tag") }),
]);

export type PublicLibraryEntity = z.infer<typeof PublicLibraryEntitySchema>;

export type PublicLibraryTrack = z.infer<typeof PublicTrackSchema>;

export type PublicAttachment = z.infer<typeof PublicAttachmentSchema>;

export type PublicTag = z.infer<typeof PublicTagSchema>;

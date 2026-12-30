import { z } from "zod";

import { LONG_TEXT_MAX_LENGTH, TEXT_MAX_LENGTH, LANGUAGE_TAG_MAX_LENGTH } from "./text/text.ts";

/** API error code returned when what an edit is based on was saved elsewhere since it was read. */
export const EDIT_CONFLICT = "edit_conflict";

/**
 * Header naming the user whose page sends a request. The tabs of a browser share one session cookie,
 * so a page may outlive the sign-in that it was opened with.
 */
export const USER_HEADER = "x-streamist-user";

/** API error code returned when the browser is now signed in as another user than `USER_HEADER`. */
export const ACCOUNT_CHANGED = "account_changed";

/** Maximum length for client-generated IDs (e.g., play IDs and command IDs). */
export const CLIENT_ID_MAX_LENGTH = 64;

const entityId = <Brand extends string>(_brand: Brand) => z.uuidv7().brand<Brand>();

export const UserIdSchema = entityId("UserId");
export type UserId = z.infer<typeof UserIdSchema>;

export const AlbumIdSchema = entityId("AlbumId");
export type AlbumId = z.infer<typeof AlbumIdSchema>;

export const ArtistIdSchema = entityId("ArtistId");
export type ArtistId = z.infer<typeof ArtistIdSchema>;

export const TrackIdSchema = entityId("TrackId");
export type TrackId = z.infer<typeof TrackIdSchema>;

export const PlaylistIdSchema = entityId("PlaylistId");
export type PlaylistId = z.infer<typeof PlaylistIdSchema>;

export const PlaylistEntryIdSchema = entityId("PlaylistEntryId");
export type PlaylistEntryId = z.infer<typeof PlaylistEntryIdSchema>;

export const ImageIdSchema = entityId("ImageId");
export type ImageId = z.infer<typeof ImageIdSchema>;

export const AttachmentIdSchema = entityId("AttachmentId");
export type AttachmentId = z.infer<typeof AttachmentIdSchema>;

export const SourceIdSchema = entityId("SourceId");
export type SourceId = z.infer<typeof SourceIdSchema>;

export const SourceFileIdSchema = entityId("SourceFileId");
export type SourceFileId = z.infer<typeof SourceFileIdSchema>;

export const AudioVariantIdSchema = entityId("AudioVariantId");
export type AudioVariantId = z.infer<typeof AudioVariantIdSchema>;

export const ImageVariantIdSchema = entityId("ImageVariantId");
export type ImageVariantId = z.infer<typeof ImageVariantIdSchema>;

export const TagIdSchema = entityId("TagId");
export type TagId = z.infer<typeof TagIdSchema>;

export const JobIdSchema = entityId("JobId");
export type JobId = z.infer<typeof JobIdSchema>;

export const JobItemIdSchema = entityId("JobItemId");
export type JobItemId = z.infer<typeof JobItemIdSchema>;

export const ArtifactIdSchema = entityId("ArtifactId");
export type ArtifactId = z.infer<typeof ArtifactIdSchema>;

export const MutationIdSchema = entityId("MutationId");
export type MutationId = z.infer<typeof MutationIdSchema>;

export const DeviceIdSchema = entityId("DeviceId");
export type DeviceId = z.infer<typeof DeviceIdSchema>;

export const RevisionSchema = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export type Revision = z.infer<typeof RevisionSchema>;

export const TimestampSchema = z.iso.datetime({ offset: true });

export type Timestamp = z.infer<typeof TimestampSchema>;

export const Sha256Schema = z
  .string()
  .regex(/^[a-f0-9]{64}$/u, "Expected a lowercase hexadecimal SHA-256");

/** The CRC-32 of a stored file, as ZIP archives record it: an unsigned 32-bit integer. */
export const Crc32Schema = z.int().nonnegative().max(0xffff_ffff);

export const NonEmptyTextSchema = z.string().trim().min(1).max(TEXT_MAX_LENGTH);

export const DescriptionSchema = z.string().max(LONG_TEXT_MAX_LENGTH).default("");

/** BCP 47 language tag (e.g., `ja`, `en-US`, `zh-Hant`) controlling line breaking and CJK glyph selection. */
export const LanguageTagSchema = z
  .string()
  .trim()
  .max(LANGUAGE_TAG_MAX_LENGTH)
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z\d]{1,8})*$/u, "Not a language tag");

export const ByteSizeSchema = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const EntityTypeSchema = z.enum([
  "user",
  "artist",
  "album",
  "track",
  "playlist",
  "image",
  "attachment",
  "source",
  "sourceFile",
  "audioVariant",
  "imageVariant",
  "tag",
]);

export type EntityType = z.infer<typeof EntityTypeSchema>;

export const ApiErrorSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]*$/u),
  message: z.string().min(1),
  requestId: z.string().min(1).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

/** A random UUIDv7, ordered by creation time. */
export function createUuidV7(now = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  for (let index = 0; index < 6; index += 1) {
    bytes[index] = Math.floor(now / 2 ** ((5 - index) * 8)) & 0xff;
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

import { z } from "zod";

const entityId = <Brand extends string>(_brand: Brand) => z.uuidv7().brand<Brand>();

export const UserIdSchema = entityId("UserId");
export const AlbumIdSchema = entityId("AlbumId");
export const ArtistIdSchema = entityId("ArtistId");
export const TrackIdSchema = entityId("TrackId");
export const PlaylistIdSchema = entityId("PlaylistId");
export const ImageIdSchema = entityId("ImageId");
export const SourceIdSchema = entityId("SourceId");
export const SourceFileIdSchema = entityId("SourceFileId");
export const AudioVariantIdSchema = entityId("AudioVariantId");
export const ImageVariantIdSchema = entityId("ImageVariantId");
export const TagIdSchema = entityId("TagId");
export const JobIdSchema = entityId("JobId");
export const JobItemIdSchema = entityId("JobItemId");
export const ArtifactIdSchema = entityId("ArtifactId");
export const MutationIdSchema = entityId("MutationId");
export const DeviceIdSchema = entityId("DeviceId");

export type UserId = z.infer<typeof UserIdSchema>;
export type AlbumId = z.infer<typeof AlbumIdSchema>;
export type ArtistId = z.infer<typeof ArtistIdSchema>;
export type TrackId = z.infer<typeof TrackIdSchema>;
export type PlaylistId = z.infer<typeof PlaylistIdSchema>;
export type ImageId = z.infer<typeof ImageIdSchema>;
export type SourceId = z.infer<typeof SourceIdSchema>;
export type SourceFileId = z.infer<typeof SourceFileIdSchema>;
export type AudioVariantId = z.infer<typeof AudioVariantIdSchema>;
export type ImageVariantId = z.infer<typeof ImageVariantIdSchema>;
export type TagId = z.infer<typeof TagIdSchema>;
export type JobId = z.infer<typeof JobIdSchema>;
export type JobItemId = z.infer<typeof JobItemIdSchema>;
export type ArtifactId = z.infer<typeof ArtifactIdSchema>;
export type MutationId = z.infer<typeof MutationIdSchema>;
export type DeviceId = z.infer<typeof DeviceIdSchema>;

export const RevisionSchema = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export type Revision = z.infer<typeof RevisionSchema>;

export const TimestampSchema = z.iso.datetime({ offset: true });
export type Timestamp = z.infer<typeof TimestampSchema>;

export const Sha256Schema = z
  .string()
  .regex(/^[a-f0-9]{64}$/u, "Expected a lowercase hexadecimal SHA-256");

export const NonEmptyTextSchema = z.string().trim().min(1).max(512);
export const DescriptionSchema = z.string().max(20_000).default("");
export const ByteSizeSchema = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const EntityTypeSchema = z.enum([
  "user",
  "artist",
  "album",
  "track",
  "playlist",
  "image",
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

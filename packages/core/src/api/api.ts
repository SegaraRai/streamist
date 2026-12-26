import { z } from "zod";

import {
  JobItemStatusSchema,
  PublicJobDetailSchema,
  PublicJobSummarySchema,
} from "../ingest/jobs.ts";
import {
  CheckpointUploadPartsRequestSchema,
  CompleteUploadRequestSchema,
  CreateUploadRequestSchema,
  CreateUploadResponseSchema,
  PendingUploadSchema,
  SignUploadPartsRequestSchema,
  UploadCheckpointPartSchema,
} from "../ingest/media.ts";
import { LibraryPartSchema } from "../library-part/schema.ts";
import {
  AlbumSchema,
  ArtistSchema,
  PlaylistSchema,
  TrackSchema,
  UserSchema,
} from "../library/entities.ts";
import { ProfilesResponseSchema } from "../library/profiles.ts";
import { PublicLibraryEntitySchema, TrackDetailsSchema } from "../library/public-library.ts";
import { MutationReceiptSchema, OfflineMutationEnvelopeSchema } from "../library/sync.ts";
import { LIMITS } from "../limits.ts";
import { PlaybackSummarySchema } from "../playback/playback.ts";
import { PlayerViewSchema } from "../playback/player-view.ts";
import {
  AlbumIdSchema,
  ApiErrorSchema,
  ArtistIdSchema,
  AttachmentIdSchema,
  ImageIdSchema,
  PlaylistIdSchema,
  RevisionSchema,
  TrackIdSchema,
} from "../primitives.ts";
import { ERROR_MESSAGE_MAX_LENGTH } from "../text/text.ts";

const success = <T extends z.ZodType>(data: T) =>
  z.object({
    ok: z.literal(true),
    data,
  });

const failure = z.object({
  ok: z.literal(false),
  error: ApiErrorSchema,
});

export const apiResult = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion("ok", [success(data), failure]);

export const PageInfoSchema = z.object({
  nextCursor: z.string().min(1).nullable(),
  hasMore: z.boolean(),
});

export const SessionSchema = z.object({
  user: UserSchema,
  revision: RevisionSchema,
  /** Whether the account owns the instance: it alone manages members and registration links. */
  instanceOwner: z.boolean(),
  /** The version the server runs. */
  serverVersion: z.string(),
});

export type Session = z.infer<typeof SessionSchema>;

export const GetSessionResponseSchema = apiResult(SessionSchema);

const LibrarySnapshotSchema = z.object({
  revision: RevisionSchema,
  entities: z.array(PublicLibraryEntitySchema),
  /** Present when the entities are only those that one view shows. */
  part: LibraryPartSchema.optional(),
});

export const LibrarySnapshotResponseSchema = apiResult(LibrarySnapshotSchema);

export const BootstrapResponseSchema = apiResult(
  z.object({
    session: SessionSchema,
    profiles: ProfilesResponseSchema,
    playback: PlaybackSummarySchema.nullable(),
    /** What the player shows; null when nothing plays, and left out when that is not known. */
    player: PlayerViewSchema.nullish(),
    library: LibrarySnapshotSchema,
  }),
);

export const TrackDetailsResponseSchema = apiResult(TrackDetailsSchema);

export const PullChangesRequestSchema = z.object({
  afterRevision: RevisionSchema,
  limit: z.int().min(1).max(1000).default(250),
});

export const PullChangesResponseSchema = apiResult(
  z.object({
    mode: z.enum(["delta", "snapshot"]),
    entities: z.array(PublicLibraryEntitySchema),
    deleted: z.array(
      z.discriminatedUnion("entityType", [
        z.object({ entityType: z.literal("artist"), id: ArtistIdSchema }),
        z.object({ entityType: z.literal("album"), id: AlbumIdSchema }),
        z.object({ entityType: z.literal("track"), id: TrackIdSchema }),
        z.object({ entityType: z.literal("playlist"), id: PlaylistIdSchema }),
        z.object({ entityType: z.literal("image"), id: ImageIdSchema }),
      ]),
    ),
    revision: RevisionSchema,
    changed: z.boolean(),
  }),
);

export const PushMutationsRequestSchema = z.object({
  mutations: z.array(OfflineMutationEnvelopeSchema).min(1).max(100),
});

export const PushMutationsResponseSchema = apiResult(
  z.object({
    receipts: z.array(MutationReceiptSchema),
    revision: RevisionSchema,
  }),
);

export const ListLibraryRequestSchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.int().min(1).max(200).default(50),
});

export const ListArtistsResponseSchema = apiResult(
  z.object({ items: z.array(ArtistSchema), page: PageInfoSchema }),
);

export const ListAlbumsResponseSchema = apiResult(
  z.object({ items: z.array(AlbumSchema), page: PageInfoSchema }),
);

export const ListTracksResponseSchema = apiResult(
  z.object({ items: z.array(TrackSchema), page: PageInfoSchema }),
);

export const ListPlaylistsResponseSchema = apiResult(
  z.object({ items: z.array(PlaylistSchema), page: PageInfoSchema }),
);

export const EntityIdParamsSchema = z.discriminatedUnion("entityType", [
  z.object({ entityType: z.literal("artist"), id: ArtistIdSchema }),
  z.object({ entityType: z.literal("album"), id: AlbumIdSchema }),
  z.object({ entityType: z.literal("track"), id: TrackIdSchema }),
  z.object({ entityType: z.literal("playlist"), id: PlaylistIdSchema }),
  z.object({ entityType: z.literal("image"), id: ImageIdSchema }),
]);

export const CreateUploadApiResponseSchema = apiResult(CreateUploadResponseSchema);

export const SignUploadPartsResponseSchema = apiResult(
  z.object({
    parts: z.array(
      z.object({
        partNumber: z.int().positive(),
        uploadUrl: z.url(),
      }),
    ),
  }),
);

export const CompleteUploadResponseSchema = apiResult(
  z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("queued"), job: PublicJobSummarySchema }),
    z.object({ outcome: z.literal("stored") }),
    z.object({ outcome: z.literal("attached"), attachmentId: AttachmentIdSchema }),
  ]),
);

export const CommitUploadSourceRequestSchema = z.object({
  targetAlbumId: AlbumIdSchema.optional(),
  discNumber: z.int().positive().max(LIMITS.trackNumber).optional(),
  sourceFileIds: z.array(z.uuid()).min(1).max(LIMITS.filesPerImport),
  transcode: z.enum(["cloud", "local"]).optional(),
});

export const CommitUploadSourceResponseSchema = apiResult(
  z.object({ job: PublicJobSummarySchema }),
);

export const LocalTransformItemsResponseSchema = apiResult(
  z.object({
    items: z.array(
      z.object({
        itemId: z.uuid(),
        sourceFileId: z.uuid(),
        status: JobItemStatusSchema,
      }),
    ),
  }),
);

const LocalTransformLeaseSchema = z.object({
  owner: z.string().regex(/^local:[\da-f-]{36}$/u),
  fence: z.int().positive(),
});

export const LocalTransformClaimResponseSchema = apiResult(
  LocalTransformLeaseSchema.extend({
    leaseExpiresAt: z.int().positive(),
    // The transcoder batch request with signed artifact destinations; its input is read locally.
    request: z.looseObject({ job_id: z.string().min(1) }),
  }),
);

export const LocalTransformResultRequestSchema = LocalTransformLeaseSchema.extend({
  result: z.looseObject({
    job_id: z.string().min(1),
    status: z.enum(["completed", "cue_detected"]),
    outputs: z
      .array(
        z.looseObject({
          name: z.string().min(1),
        }),
      )
      .max(LIMITS.transformOutputs),
  }),
});

export const LocalTransformFailureRequestSchema = LocalTransformLeaseSchema.extend({
  message: z.string().trim().min(1).max(ERROR_MESSAGE_MAX_LENGTH),
});

export const SystemReadinessResponseSchema = apiResult(
  z.object({
    releaseId: z.string().min(1),
    ready: z.boolean(),
    capabilities: z.object({
      mediaTransform: z.object({
        available: z.boolean(),
        state: z.enum(["deploying", "ready", "degraded"]),
        message: z.string().nullable(),
        startedAt: z.iso.datetime().nullable(),
        readyAt: z.iso.datetime().nullable(),
        updatedAt: z.iso.datetime().nullable(),
      }),
    }),
  }),
);

export const EntityRedirectTypeSchema = z.enum(["album", "artist"]);

export type EntityRedirectType = z.infer<typeof EntityRedirectTypeSchema>;

export const EntityRedirectResponseSchema = apiResult(
  z.object({
    targetId: z.string().min(1).max(128).nullable(),
  }),
);

export const ListJobsResponseSchema = apiResult(
  z.object({
    jobs: z.array(PublicJobSummarySchema),
    page: PageInfoSchema,
  }),
);

export const GetJobResponseSchema = apiResult(PublicJobDetailSchema);

/**
 * Internal observability contract. This must never be mounted on a user-facing
 * API route because it contains storage and workflow implementation details.
 */
export const ListPendingUploadsResponseSchema = apiResult(
  z.object({
    uploads: z.array(PendingUploadSchema),
  }),
);

export const GetPendingUploadResponseSchema = apiResult(PendingUploadSchema);

export const CheckpointUploadPartsResponseSchema = apiResult(
  z.object({
    checkpointedParts: z.array(UploadCheckpointPartSchema),
  }),
);

export const AbortUploadResponseSchema = apiResult(
  z.object({
    aborted: z.literal(true),
  }),
);

export const ApiSchemas = {
  getSession: {
    response: GetSessionResponseSchema,
  },
  snapshot: {
    response: LibrarySnapshotResponseSchema,
  },
  trackDetails: {
    response: TrackDetailsResponseSchema,
  },
  pullChanges: {
    request: PullChangesRequestSchema,
    response: PullChangesResponseSchema,
  },
  listLibrary: { request: ListLibraryRequestSchema },
  createUpload: {
    request: CreateUploadRequestSchema,
    response: CreateUploadApiResponseSchema,
  },
  signUploadParts: {
    request: SignUploadPartsRequestSchema,
    response: SignUploadPartsResponseSchema,
  },
  listPendingUploads: {
    response: ListPendingUploadsResponseSchema,
  },
  getPendingUpload: {
    response: GetPendingUploadResponseSchema,
  },
  checkpointUploadParts: {
    request: CheckpointUploadPartsRequestSchema,
    response: CheckpointUploadPartsResponseSchema,
  },
  abortUpload: {
    response: AbortUploadResponseSchema,
  },
  completeUpload: {
    request: CompleteUploadRequestSchema,
    response: CompleteUploadResponseSchema,
  },
  commitUploadSource: {
    request: CommitUploadSourceRequestSchema,
    response: CommitUploadSourceResponseSchema,
  },
  systemReadiness: {
    response: SystemReadinessResponseSchema,
  },
  listJobs: {
    response: ListJobsResponseSchema,
  },
  getJob: {
    response: GetJobResponseSchema,
  },
} as const;

/** A `/media/{source|audio|image}/{id}` path, or the same path on an absolute URL. */
export const MediaLinkPathSchema = z
  .string()
  .max(4096)
  .transform((value, context) => {
    let pathname = value;
    if (!value.startsWith("/")) {
      try {
        pathname = new URL(value).pathname;
      } catch {
        pathname = "";
      }
    }
    const match = /^\/media\/(source|audio|image)\/([0-9A-Za-z_-]{1,128})$/u.exec(pathname);
    if (!match) {
      context.addIssue({
        code: "custom",
        message: "Expected a /media/{source|audio|image}/{id} path",
      });
      return z.NEVER;
    }
    return `/media/${match[1]}/${match[2]}`;
  });

export const CreateMediaLinksRequestSchema = z.object({
  paths: z.array(MediaLinkPathSchema).min(1).max(LIMITS.mediaLinks),
});

export const MediaLinkSchema = z.object({
  path: z.string(),
  url: z.url(),
  filename: z.string().min(1),
  mediaType: z.string().min(1),
  byteSize: z.number().int().nonnegative().nullable(),
  expiresAt: z.string(),
});

export const CreateMediaLinksResponseSchema = apiResult(
  z.object({
    links: z.array(MediaLinkSchema),
  }),
);

export const MediaQualitySchema = z.enum(["original", "encoded"]);

/** Tracks, albums, artists or playlists to export as one ZIP archive. */
export const CreateMediaArchiveRequestSchema = z.object({
  ids: z.array(z.string().min(1).max(128)).min(1).max(LIMITS.mediaLinks),
  quality: MediaQualitySchema,
});

/** A short-lived link to the archive; it carries its own authorization, like a signed link. */
export const MediaArchiveLinkSchema = z.object({
  url: z.url(),
  filename: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  fileCount: z.number().int().positive(),
  /** Requested IDs that had no file of this quality. */
  missing: z.array(z.string()),
  expiresAt: z.string(),
});

export const CreateMediaArchiveResponseSchema = apiResult(MediaArchiveLinkSchema);

export type CreateMediaArchiveRequest = z.infer<typeof CreateMediaArchiveRequestSchema>;
export type MediaArchiveLink = z.infer<typeof MediaArchiveLinkSchema>;
export type CreateMediaLinksRequest = z.infer<typeof CreateMediaLinksRequestSchema>;
export type MediaLink = z.infer<typeof MediaLinkSchema>;

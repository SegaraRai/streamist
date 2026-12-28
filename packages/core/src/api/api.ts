import { z } from "zod";

import {
  JobItemStatusSchema,
  PublicJobDetailSchema,
  PublicJobSummarySchema,
} from "../ingest/jobs.ts";
import {
  CreateUploadResponseSchema,
  PendingUploadSchema,
  UploadCheckpointPartSchema,
} from "../ingest/media.ts";
import { TrackFileTagsSchema } from "../ingest/media.ts";
import { LibraryPartSchema, LibraryStretchSchema } from "../library-part/schema.ts";
import { UserSchema } from "../library/entities.ts";
import { ProfilesResponseSchema } from "../library/profiles.ts";
import { PublicLibraryEntitySchema, TrackDetailsSchema } from "../library/public-library.ts";
import { SEARCH_QUERY_MAX_LENGTH } from "../library/search.ts";
import { OfflineMutationEnvelopeSchema } from "../library/sync.ts";
import { VisibilityPreviewSchema } from "../library/visibility-preview.ts";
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
  TagIdSchema,
  TrackIdSchema,
} from "../primitives.ts";
import { ERROR_MESSAGE_MAX_LENGTH, TEXT_MAX_LENGTH } from "../text/text.ts";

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

const PageInfoSchema = z.object({
  nextCursor: z.string().min(1).nullable(),
  hasMore: z.boolean(),
});

export const SessionSchema = z.object({
  user: UserSchema,
  revision: RevisionSchema,
  /** True if this account is the instance owner, with permission to manage members and invitations. */
  instanceOwner: z.boolean(),
  /** The version the server runs. */
  serverVersion: z.string(),
});

export type Session = z.infer<typeof SessionSchema>;

export const GetSessionResponseSchema = apiResult(SessionSchema);

const LibrarySnapshotSchema = z.object({
  revision: RevisionSchema,
  entities: z.array(PublicLibraryEntitySchema),
  /** Present when the response contains only a partial subset of entities for a single view. */
  part: LibraryPartSchema.optional(),
});

export const LibrarySnapshotResponseSchema = apiResult(LibrarySnapshotSchema);

export const BootstrapResponseSchema = apiResult(
  z.object({
    session: SessionSchema,
    profiles: ProfilesResponseSchema,
    playback: PlaybackSummarySchema.nullable(),
    /** Current player view; null when idle, or omitted when playback state is unavailable. */
    player: PlayerViewSchema.nullish(),
    library: LibrarySnapshotSchema,
  }),
);

/** Asks for entities by ID, or for the next of a type after an ID. */
export const ReadEntitiesRequestSchema = z.union([
  z.strictObject({
    ids: z.array(z.uuid()).min(1).max(1_000),
    /** Also what they contain: tracks, albums, credited artists, images and attachments. */
    contents: z.boolean().optional(),
    /** Also what they name: the albums of tracks, and the artists and tags of both. */
    names: z.boolean().optional(),
    /** The same, and the playlists that tracks are in: what a device needs to show saved tracks. */
    around: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.enum(["album", "artist", "playlist", "tag"]),
    after: z.uuid().optional(),
  }),
]);

export type ReadEntitiesRequest = z.infer<typeof ReadEntitiesRequestSchema>;

export const ReadEntitiesResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
    entities: z.array(PublicLibraryEntitySchema),
    /** What to continue after, or null at the end of the list. */
    next: z.string().nullable(),
  }),
);

export const LibraryRevisionResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
  }),
);

/** Asks for what a device has to do so that its copy of the library is up to date. */
export const LibraryChangesRequestSchema = z.object({
  /** Which library the copy is of, as an earlier answer named it; empty for a new copy. */
  copy: z.string().max(128).default(""),
  /** The last change that it holds. */
  cursor: z.coerce.number().int().nonnegative().default(0),
  /** The revision for which it is complete, or 0. */
  revision: z.coerce.number().int().nonnegative().default(0),
  /** What a managed profile saw then, as `visible.seen` named it. */
  seen: z.string().max(128).default(""),
});

export type LibraryChangesRequest = z.infer<typeof LibraryChangesRequestSchema>;

/** One step of `LibraryChangesRequestSchema`. The native apps read it, in Rust. */
export const LibraryChangesResponseSchema = apiResult(
  z.object({
    copy: z.string(),
    /** Whether to empty the copy first, since it is of another library or in another form. */
    restart: z.boolean(),
    cursor: z.int().nonnegative(),
    revision: RevisionSchema,
    /** Whether to ask again, as the copy is not complete with this step. */
    more: z.boolean(),
    entities: z.array(PublicLibraryEntitySchema),
    /** IDs of entities that are no more. */
    deleted: z.array(z.string()),
    /** For a managed profile, instead of entities, which it reads by ID; null if nothing changed. */
    visible: z
      .object({
        seen: z.string(),
        /** All that it sees, in the form of `packIds`; null if that is the same as before. */
        ids: z.string().nullable(),
        /** Entities to read again if the copy has them. */
        changed: z.array(z.string()),
      })
      .nullable(),
  }),
);

export type LibraryChanges = Extract<
  z.infer<typeof LibraryChangesResponseSchema>,
  {
    ok: true;
  }
>["data"];

/** A stretch of a list, with the entities that its items are and name. */
export const LibraryListResponseSchema = apiResult(
  LibraryStretchSchema.extend({
    revision: RevisionSchema,
    entities: z.array(PublicLibraryEntitySchema),
  }),
);

/** What a page shows; see `LibraryPartRequestSchema`. */
export const LibraryPartResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
    part: LibraryPartSchema,
    entities: z.array(PublicLibraryEntitySchema),
  }),
);

/** What a profile would show; see `VisibilityPreviewRequestSchema`. */
export const VisibilityPreviewAnswerSchema = VisibilityPreviewSchema.extend({
  revision: RevisionSchema,
  entities: z.array(PublicLibraryEntitySchema),
  /** How many albums and tracks carry the tags, for a list of these. */
  tagUsage: LibraryPartSchema.shape.tagUsage,
});

/** The answer to `TrackIdsRequestSchema`. */
export const TrackIdsResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
    /** When a queue of these tracks starts; see `contextStartTime`. */
    startedAt: z.iso.datetime(),
    /** See `packIds`. */
    ids: z.string(),
  }),
);

/** Asks for the albums or artists whose names are the likest to that of one, to merge it into. */
export const SimilarCollectionsRequestSchema = z.object({
  kind: z.enum(["album", "artist"]),
  id: z.uuid(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type SimilarCollectionsRequest = z.infer<typeof SimilarCollectionsRequestSchema>;

export const SimilarCollectionsResponseSchema = apiResult(
  z.object({
    /** How many others there are. */
    total: z.int().nonnegative(),
    collections: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
      }),
    ),
  }),
);

/** Asks for the artists that have one of these names, as an import matches them. */
export const ArtistsNamedRequestSchema = z.strictObject({
  names: z.array(z.string().max(TEXT_MAX_LENGTH)).min(1).max(200),
});

export type ArtistsNamedRequest = z.infer<typeof ArtistsNamedRequestSchema>;

export const ArtistsNamedResponseSchema = apiResult(
  z.object({
    artists: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        aliases: z.array(z.string()),
        /** How many albums and tracks credit the artist. */
        credits: z.int().nonnegative(),
      }),
    ),
  }),
);

export const LibrarySearchRequestSchema = z.object({
  query: z.string().max(SEARCH_QUERY_MAX_LENGTH),
  kind: z.enum(["artist", "album", "playlist", "track"]).optional(),
  offset: z.coerce.number().int().nonnegative().max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(30),
});

export type LibrarySearchRequest = z.infer<typeof LibrarySearchRequestSchema>;

export const LibrarySearchResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
    total: z.int().nonnegative(),
    results: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["artist", "album", "playlist", "track"]),
        title: z.string(),
      }),
    ),
  }),
);

export const MatchTracksRequestSchema = z.object({
  query: z.string().max(SEARCH_QUERY_MAX_LENGTH),
});

export const MatchTracksResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
    /** How many match; `trackIds` stops at the most that a batch edit takes. */
    total: z.int().nonnegative(),
    trackIds: z.array(TrackIdSchema),
  }),
);

export const TagUsageResponseSchema = apiResult(
  z.object({
    revision: RevisionSchema,
    tags: z.array(
      z.object({
        id: TagIdSchema,
        name: z.string(),
        albums: z.int().nonnegative(),
        tracks: z.int().nonnegative(),
      }),
    ),
  }),
);

export const TrackDetailsResponseSchema = apiResult(TrackDetailsSchema);

export const TrackFileTagsResponseSchema = apiResult(TrackFileTagsSchema);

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

const MediaLinkSchema = z.object({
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

const MediaQualitySchema = z.enum(["original", "encoded"]);

/** Tracks, albums, artists or playlists to export as one ZIP archive. */
export const CreateMediaArchiveRequestSchema = z.object({
  ids: z.array(z.string().min(1).max(128)).min(1).max(LIMITS.mediaLinks),
  quality: MediaQualitySchema,
});

/** Short-lived pre-authorized download link for the generated ZIP archive. */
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
export type MediaLink = z.infer<typeof MediaLinkSchema>;

import { z } from "zod";

import { ArtistCreditsInputSchema, ArtistCreditsSchema } from "../library/credits.ts";
import {
  AlbumDiscSchema,
  AlbumSchema,
  ArtistSchema,
  ImageOwnerSchema,
  ImageRoleSchema,
  ReleaseDateSchema,
  TagIdsSchema,
  discsOf,
} from "../library/entities.ts";
import { LIMITS } from "../limits.ts";
import { localeSetting } from "../locale.ts";
import {
  AlbumIdSchema,
  ArtistIdSchema,
  AttachmentIdSchema,
  ImageIdSchema,
  LanguageTagSchema,
  MutationIdSchema,
  NonEmptyTextSchema,
  PlaylistEntryIdSchema,
  PlaylistIdSchema,
  RevisionSchema,
  TagIdSchema,
  TimestampSchema,
  TrackIdSchema,
  UserIdSchema,
} from "../primitives.ts";
import {
  GENRE_MAX_LENGTH,
  GRANT_NAME_MAX_LENGTH,
  LYRICS_MAX_LENGTH,
  TAG_NAME_MAX_LENGTH,
  USERNAME_MAX_LENGTH,
  USER_AGENT_MAX_LENGTH,
  lineInput,
  optionalLineInput,
  textInput,
} from "../text/text.ts";

/** How long a deletion stays in the trash, where it can be restored, before it is purged. */
export const TRASH_RETENTION_DAYS = 30;

// What a command may change is tidied as it comes in; see `text.ts`.

const AliasesInputSchema = z.array(lineInput());

const DiscsInputSchema = discsOf(
  AlbumDiscSchema.extend({
    title: lineInput().nullable().default(null),
    catalog: lineInput().nullable().default(null),
  }),
);

export const PlaylistCreateCommandSchema = z.object({
  type: z.literal("playlist.create"),
  playlistId: PlaylistIdSchema,
  title: lineInput(),
  description: textInput().optional(),
  trackIds: z.array(TrackIdSchema).max(LIMITS.playlistTracks).default([]),
});

export const PlaylistUpdateCommandSchema = z.object({
  type: z.literal("playlist.update"),
  playlistId: PlaylistIdSchema,
  patch: z
    .object({
      title: lineInput().optional(),
      description: textInput().optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty"),
});

export const PlaylistDeleteCommandSchema = z.object({
  type: z.literal("playlist.delete"),
  playlistId: PlaylistIdSchema,
});

export const PlaylistTracksAddCommandSchema = z.object({
  type: z.literal("playlist.tracks.add"),
  playlistId: PlaylistIdSchema,
  trackIds: z.array(TrackIdSchema).min(1).max(LIMITS.playlistEdit),
});

export const PlaylistEntriesRemoveCommandSchema = z.object({
  type: z.literal("playlist.entries.remove"),
  playlistId: PlaylistIdSchema,
  entryIds: z.array(PlaylistEntryIdSchema).min(1).max(LIMITS.playlistEdit),
});

export const PlaylistEntriesReorderCommandSchema = z.object({
  type: z.literal("playlist.entries.reorder"),
  playlistId: PlaylistIdSchema,
  entryId: PlaylistEntryIdSchema,
  beforeId: PlaylistEntryIdSchema.optional(),
  afterId: PlaylistEntryIdSchema.optional(),
});

export const TrackUpdateCommandSchema = z.object({
  type: z.literal("track.update"),
  trackId: TrackIdSchema,
  patch: z
    .object({
      title: lineInput().optional(),
      sortTitle: optionalLineInput().nullable().optional(),
      language: LanguageTagSchema.nullable().optional(),
      albumId: AlbumIdSchema.optional(),
      credits: ArtistCreditsInputSchema.optional(),
      discNumber: z.int().positive().optional(),
      trackNumber: z.int().nonnegative().optional(),
      comment: textInput().nullable().optional(),
      lyrics: textInput(LYRICS_MAX_LENGTH)
        .nullable()
        .optional()
        .describe(
          "Plain text, or LRC to have the player follow the lines: [mm:ss.xx] before each, and a translation as a second line with the same time.",
        ),
      releaseDate: ReleaseDateSchema.nullable().optional(),
      genre: optionalLineInput(GENRE_MAX_LENGTH).nullable().optional(),
      bpm: z.number().positive().nullable().optional(),
      tagIds: TagIdsSchema.optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty"),
});

export const TrackBatchPatchSchema = z
  .object({
    addTagIds: TagIdsSchema.optional(),
    removeTagIds: TagIdsSchema.optional(),
    genre: optionalLineInput(GENRE_MAX_LENGTH).nullable().optional(),
    releaseDate: ReleaseDateSchema.nullable().optional(),
    credits: ArtistCreditsInputSchema.optional(),
  })
  .refine(
    (patch) =>
      (patch.addTagIds !== undefined && patch.addTagIds.length > 0) ||
      (patch.removeTagIds !== undefined && patch.removeTagIds.length > 0) ||
      patch.genre !== undefined ||
      patch.releaseDate !== undefined ||
      patch.credits !== undefined,
    "Patch cannot be empty",
  );

export const TrackBatchUpdateCommandSchema = z.object({
  type: z.literal("track.batchUpdate"),
  trackIds: z.array(TrackIdSchema).min(1).max(LIMITS.playlistTracks),
  patch: TrackBatchPatchSchema,
});

export const TrackDeleteCommandSchema = z.object({
  type: z.literal("track.delete"),
  trackId: TrackIdSchema,
});

export const ArtistCreateCommandSchema = z.object({
  type: z.literal("artist.create"),
  artistId: ArtistIdSchema,
  name: lineInput(),
  aliases: AliasesInputSchema.default([]),
  description: textInput().optional(),
});

export const AlbumCreateCommandSchema = z.object({
  type: z.literal("album.create"),
  albumId: AlbumIdSchema,
  title: lineInput(),
  credits: ArtistCreditsInputSchema,
  releaseDate: AlbumSchema.shape.releaseDate,
  discs: DiscsInputSchema.default([]),
});

export const AlbumUpdateCommandSchema = z.object({
  type: z.literal("album.update"),
  albumId: AlbumIdSchema,
  patch: z
    .object({
      title: lineInput().optional(),
      sortTitle: optionalLineInput().nullable().optional(),
      language: LanguageTagSchema.nullable().optional(),
      releaseDate: AlbumSchema.shape.releaseDate.unwrap().optional(),
      discs: DiscsInputSchema.optional(),
      description: textInput().optional(),
      credits: ArtistCreditsInputSchema.optional(),
      tagIds: TagIdsSchema.optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty"),
});

export const AlbumTagsMoveToTracksCommandSchema = z.object({
  type: z.literal("album.tags.moveToTracks"),
  albumId: AlbumIdSchema,
  tagIds: TagIdsSchema.refine((ids) => ids.length > 0, "Choose at least one tag"),
});

export const AlbumDeleteCommandSchema = z.object({
  type: z.literal("album.delete"),
  albumId: AlbumIdSchema,
});

export const AlbumMergeCommandSchema = z
  .object({
    type: z.literal("album.merge"),
    sourceAlbumId: AlbumIdSchema,
    targetAlbumId: AlbumIdSchema,
  })
  .refine((value) => value.sourceAlbumId !== value.targetAlbumId, "Albums must differ");

export const ArtistUpdateCommandSchema = z.object({
  type: z.literal("artist.update"),
  artistId: ArtistIdSchema,
  patch: z
    .object({
      name: lineInput().optional(),
      aliases: AliasesInputSchema.optional(),
      sortName: optionalLineInput().nullable().optional(),
      language: LanguageTagSchema.nullable().optional(),
      description: textInput().optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty"),
});

export const ArtistDeleteCommandSchema = z.object({
  type: z.literal("artist.delete"),
  artistId: ArtistIdSchema,
});

export const ArtistMergeCommandSchema = z
  .object({
    type: z.literal("artist.merge"),
    sourceArtistId: ArtistIdSchema,
    targetArtistId: ArtistIdSchema,
    /** Keep the source artist's name as `creditedAs` on credits that had none (default true). */
    preserveCreditedAs: z.boolean().optional(),
  })
  .refine((value) => value.sourceArtistId !== value.targetArtistId, "Artists must differ");

const mergeCredits = z.object({
  credits: ArtistCreditsSchema,
});
const changedCredits = z.object({
  title: NonEmptyTextSchema,
  before: mergeCredits,
  after: mergeCredits,
});
export const ArtistMergePreviewSchema = z.object({
  revision: RevisionSchema,
  removedArtist: ArtistSchema.pick({
    id: true,
    name: true,
    description: true,
    sortName: true,
  }).extend({ aliases: z.array(NonEmptyTextSchema) }),
  retainedArtist: ArtistSchema.pick({ id: true, name: true }).extend({
    previousAliases: z.array(NonEmptyTextSchema),
    aliases: z.array(NonEmptyTextSchema),
  }),
  albums: z.array(changedCredits.extend({ id: AlbumIdSchema })),
  tracks: z.array(changedCredits.extend({ id: TrackIdSchema })),
  images: z.array(
    z.object({
      id: ImageIdSchema,
      name: NonEmptyTextSchema,
      previousRole: ImageRoleSchema.nullable(),
      role: ImageRoleSchema.nullable(),
    }),
  ),
});
export type ArtistMergePreview = z.infer<typeof ArtistMergePreviewSchema>;

export const ImageUpdateCommandSchema = z.object({
  type: z.literal("image.update"),
  imageId: ImageIdSchema,
  patch: z
    .object({
      name: lineInput().optional(),
      role: ImageRoleSchema.nullable().optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty"),
});

export const ImageMoveCommandSchema = z.object({
  type: z.literal("image.move"),
  imageId: ImageIdSchema,
  owner: ImageOwnerSchema,
  role: ImageRoleSchema.nullable().optional(),
});

export const ImageDeleteCommandSchema = z.object({
  type: z.literal("image.delete"),
  imageId: ImageIdSchema,
});

export const ImageRoleReplaceCommandSchema = z.object({
  type: z.literal("image.role.replace"),
  owner: ImageOwnerSchema,
  role: ImageRoleSchema,
  imageId: ImageIdSchema.nullable(),
});

export const ArtworkClearCommandSchema = z.object({
  type: z.literal("artwork.clear"),
  owner: ImageOwnerSchema,
});

export const AttachmentUpdateCommandSchema = z.object({
  type: z.literal("attachment.update"),
  attachmentId: AttachmentIdSchema,
  patch: z.object({
    name: lineInput(),
  }),
});

export const AttachmentMoveCommandSchema = z.object({
  type: z.literal("attachment.move"),
  attachmentId: AttachmentIdSchema,
  albumId: AlbumIdSchema,
});

export const AttachmentDeleteCommandSchema = z.object({
  type: z.literal("attachment.delete"),
  attachmentId: AttachmentIdSchema,
});

export const TagCreateCommandSchema = z.object({
  type: z.literal("tag.create"),
  tagId: TagIdSchema,
  name: lineInput(TAG_NAME_MAX_LENGTH),
});

export const TagUpdateCommandSchema = z.object({
  type: z.literal("tag.update"),
  tagId: TagIdSchema,
  patch: z.object({
    name: lineInput(TAG_NAME_MAX_LENGTH),
  }),
});

export const TagDeleteCommandSchema = z.object({
  type: z.literal("tag.delete"),
  tagId: TagIdSchema,
});

export const LibraryCommandSchema = z.discriminatedUnion("type", [
  ArtistCreateCommandSchema,
  AlbumCreateCommandSchema,
  PlaylistCreateCommandSchema,
  PlaylistUpdateCommandSchema,
  PlaylistDeleteCommandSchema,
  PlaylistTracksAddCommandSchema,
  PlaylistEntriesRemoveCommandSchema,
  PlaylistEntriesReorderCommandSchema,
  TrackUpdateCommandSchema,
  TrackBatchUpdateCommandSchema,
  TrackDeleteCommandSchema,
  AlbumUpdateCommandSchema,
  AlbumTagsMoveToTracksCommandSchema,
  AlbumDeleteCommandSchema,
  AlbumMergeCommandSchema,
  ArtistUpdateCommandSchema,
  ArtistDeleteCommandSchema,
  ArtistMergeCommandSchema,
  ImageUpdateCommandSchema,
  ImageMoveCommandSchema,
  ImageDeleteCommandSchema,
  ImageRoleReplaceCommandSchema,
  ArtworkClearCommandSchema,
  AttachmentUpdateCommandSchema,
  AttachmentMoveCommandSchema,
  AttachmentDeleteCommandSchema,
  TagCreateCommandSchema,
  TagUpdateCommandSchema,
  TagDeleteCommandSchema,
]);

export const LibraryCommandEnvelopeSchema = z.object({
  commandId: MutationIdSchema,
  userId: UserIdSchema,
  baseRevision: RevisionSchema,
  createdAt: TimestampSchema,
  command: LibraryCommandSchema,
});

export const LibraryCommandReceiptSchema = z.object({
  commandId: MutationIdSchema,
  outcome: z.enum(["applied", "duplicate", "conflict", "rejected"]),
  revision: RevisionSchema,
  eventIds: z.array(z.string().min(1)),
  errorCode: z.string().min(1).nullable(),
});

export const AccountUpdateRequestSchema = z
  .object({
    displayName: lineInput().optional(),
    /** A supported language in any form, such as `ja` or `ja-JP`, or `auto` to follow each device. */
    locale: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .refine((value) => localeSetting(value) !== null, "Unsupported language")
      .optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty");

export const SessionSummarySchema = z.object({
  id: z.string().min(1),
  createdAt: TimestampSchema,
  lastSeenAt: TimestampSchema,
  expiresAt: TimestampSchema,
  userAgent: z.string().max(USER_AGENT_MAX_LENGTH).nullable(),
  current: z.boolean(),
});

export const PasskeySummarySchema = z.object({
  id: z.string().min(1),
  name: NonEmptyTextSchema,
  createdAt: TimestampSchema,
  deviceType: z.string().min(1),
  backedUp: z.boolean(),
  transports: z.array(z.string()),
});

export const PasskeyRenameRequestSchema = z.object({
  name: lineInput(),
});

export const SessionRevokeResultSchema = z.object({
  revokedCurrent: z.boolean(),
});

/** What an account holder calls an app, the CLI or an MCP client they connected. */
export const GrantNameSchema = lineInput(GRANT_NAME_MAX_LENGTH);

/** A grant an app, the CLI or an MCP client holds: one accepted authorization and its tokens. */
export const GrantSummarySchema = z.object({
  id: z.string().min(1),
  client: z.object({
    id: z.string().min(1),
    name: NonEmptyTextSchema,
    platform: z.enum(["CLI", "MCP", "Windows", "Android"]),
    /**
     * The host of the URL an MCP client named itself by, through its Client ID Metadata
     * Document; null for Streamist's own clients.
     */
    host: z.string().min(1).nullable(),
  }),
  /** The account holder's name for it; null shows the client's name. */
  name: z.string().min(1).nullable(),
  scopes: z.array(z.string().min(1)),
  /**
   * The scopes the caller may give it or take from it. Absent where nothing can be changed: for a
   * caller other than a browser, and for an app that requires every scope.
   */
  optionalScopes: z.array(z.string().min(1)).optional(),
  createdAt: TimestampSchema,
  /** When it last renewed its tokens, which it does every few minutes while in use. */
  lastUsedAt: TimestampSchema,
  expiresAt: TimestampSchema,
  /** Whether the request itself comes with this grant. */
  current: z.boolean(),
});

export const GrantRenameRequestSchema = z.object({
  name: GrantNameSchema.nullable(),
});

/** The optional scopes a grant is to hold; the ones its client requires stay whatever this says. */
export const GrantScopesRequestSchema = z.object({
  scopes: z.array(z.string().min(1)).max(64),
});

export const GrantRevokeResultSchema = z.object({
  revokedCurrent: z.boolean(),
});

/** A member of the instance, as its owner sees them. */
export const MemberSummarySchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1).max(USERNAME_MAX_LENGTH),
  displayName: NonEmptyTextSchema,
  owner: z.boolean(),
  createdAt: TimestampSchema,
  /** When a browser session or connected app of theirs was last in use; null when never. */
  lastActiveAt: TimestampSchema.nullable(),
});

/** An unused registration link. */
export const InvitationSummarySchema = z.object({
  id: z.string().min(1),
  /** The username it registers; null lets the invitee choose one. */
  username: z.string().min(1).max(USERNAME_MAX_LENGTH).nullable(),
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
});

/** A daily backup of the accounts database and every library. */
export const BackupRunSchema = z.object({
  startedAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
  /**
   * running: not finished yet; succeeded: every library written; partial: some libraries were
   * not; failed: stopped before it backed up everything; interrupted: stopped without saying why.
   */
  outcome: z.enum(["running", "succeeded", "partial", "failed", "interrupted"]),
  /** Libraries written. */
  libraries: z.int().nonnegative(),
  /** Why each library that was not written failed. */
  failures: z.array(z.string()),
  /** Why the run stopped, when it failed. */
  error: z.string().nullable(),
});

/** How long the backup bucket and run history keep each daily backup generation. */
export const BACKUP_RETENTION_DAYS = 90;

/** How long an invitation link remains valid before it expires. */
export const INVITATION_EXPIRY_DAYS = 7;

/** Days of inactivity before a connected app or agent is disconnected automatically. */
export const CONNECTED_APP_IDLE_DAYS = 30;

export const BackupStatusSchema = z.object({
  /** The most recent run, or null before the first. */
  latest: BackupRunSchema.nullable(),
  /** When the last run that wrote everything finished. */
  lastSucceededAt: TimestampSchema.nullable(),
  /** When the next run is due. */
  nextRunAt: TimestampSchema,
});

export type BackupStatus = z.infer<typeof BackupStatusSchema>;

export const InvitationCreateRequestSchema = z.object({
  /** Empty or null lets the invitee choose a username. */
  username: optionalLineInput(USERNAME_MAX_LENGTH)
    .nullish()
    .transform((value) => value || null),
});

/** A new registration link: shown once, since only its hash is kept. */
export const InvitationCreatedSchema = z.object({
  invitation: InvitationSummarySchema,
  url: z.url(),
  /** Whether it took the place of an unused link for the same username. */
  replaced: z.boolean(),
});

export const RepairReportSchema = z.object({
  revision: RevisionSchema,
  danglingPlaylistEntries: z.int().nonnegative(),
  danglingImageOwners: z.int().nonnegative(),
  danglingTrackAlbumIds: z.int().nonnegative(),
  danglingTrackArtistIds: z.int().nonnegative(),
  orphanVariants: z.int().nonnegative(),
  /** Imported logs, notes and booklets that no album holds yet; missing from older reports. */
  unattachedFiles: z.int().nonnegative().default(0),
  /** Artists that nothing credits and no one described; missing from older reports. */
  unusedArtists: z.int().nonnegative().default(0),
  terminalJobsMissingEntities: z.int().nonnegative(),
  missingVariantObjects: z.int().nonnegative(),
  missingSourceObjects: z.int().nonnegative(),
  unreferencedArtifactObjects: z.int().nonnegative(),
  requeuedJobs: z.int().nonnegative(),
  queuedArtifactDeletions: z.int().nonnegative(),
  /** Images rendered at sizes other than the current ones. */
  outdatedImages: z.int().nonnegative(),
  /** Of those, the images queued to be rendered again. */
  queuedImageRefreshes: z.int().nonnegative(),
  /** Sources missing current image placeholders, source technical info, or audio analysis. */
  outdatedMetadata: z.int().nonnegative(),
  /** Of those, the inspect jobs queued to backfill their metadata without re-encoding. */
  queuedMetadataBackfills: z.int().nonnegative(),
  /** Repair jobs created for local execution when `transcode: "local"` is requested. */
  localRepairJobIds: z.array(z.string()),
  /** Some objects in the bucket were not looked at. */
  objectScanTruncated: z.boolean(),
  /** Only a batch of unrecorded job expectations was backfilled during this check. */
  jobScanTruncated: z.boolean(),
  applied: z.boolean(),
  eventIds: z.array(z.string().min(1)),
});

export const RepairStatusSchema = z.object({
  checkedAt: z.iso.datetime(),
  applied: z.boolean(),
  trigger: z.enum(["manual", "scheduled"]),
  report: RepairReportSchema,
});

export const ActiveRepairJobSchema = z.object({
  jobId: z.string(),
  totalItems: z.int().nonnegative(),
  completedItems: z.int().nonnegative(),
  failedItems: z.int().nonnegative(),
  runningItems: z.int().nonnegative(),
  pendingItems: z.int().nonnegative(),
});

export const LibraryUsageSchema = z.object({
  revision: RevisionSchema,
  entities: z.record(z.string(), z.int().nonnegative()),
  sourceBytes: z.int().nonnegative(),
  variantBytes: z.int().nonnegative(),
  pendingDeletionObjects: z.int().nonnegative(),
  deletionOutbox: z.object({
    pending: z.int().nonnegative(),
    leased: z.int().nonnegative(),
    retrying: z.int().nonnegative(),
    completed: z.int().nonnegative(),
    protected: z.int().nonnegative(),
  }),
  jobs: z.record(z.string(), z.int().nonnegative()),
  /** What the trash holds. */
  trash: z.object({
    entries: z.int().nonnegative(),
    bytes: z.int().nonnegative(),
  }),
  /** The size of the history the library keeps beside its music, for finding what grows. */
  records: z.object({
    /** Files of every import, and what was made of them. */
    jobItems: z.int().nonnegative(),
    artifacts: z.int().nonnegative(),
    /** The stored instructions of every import file, in bytes. */
    commandBytes: z.int().nonnegative(),
    /** Changes kept for apps that sync. */
    syncEvents: z.int().nonnegative(),
    /** What was played, one record for each stretch on a device. */
    plays: z.int().nonnegative().default(0),
  }),
  /** Most recent check or repair summary stored by the library. */
  lastRepair: RepairStatusSchema.nullable(),
  /** Progress of currently running or queued repair jobs, if any. */
  activeRepairJob: ActiveRepairJobSchema.nullable(),
});

export const ObjectReconciliationReportSchema = z.object({
  attempted: z.int().nonnegative(),
  deleted: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  protected: z.int().nonnegative(),
  remaining: z.int().nonnegative(),
});

/** One deletion in the trash: what a delete command removed, restorable until `purgeAt`. */
export const TrashEntrySchema = z.object({
  id: z.string().min(1),
  /** What was deleted: the kind of entity the delete command named. */
  kind: z.enum(["track", "album", "artist", "playlist", "image", "attachment", "tag"]),
  name: z.string(),
  /** Tracks it removed, the album's own included. */
  trackCount: z.int().nonnegative(),
  imageCount: z.int().nonnegative(),
  /** Stored bytes that go when it is purged. */
  byteSize: z.int().nonnegative(),
  deletedAt: z.iso.datetime(),
  purgeAt: z.iso.datetime(),
});

export const TrashListSchema = z.object({
  entries: z.array(TrashEntrySchema),
});

export const TrashRestoreResultSchema = z.object({
  revision: RevisionSchema,
  /** Entities put back. */
  restored: z.int().nonnegative(),
});

export const TrashPurgeResultSchema = z.object({
  purged: z.int().nonnegative(),
});

/**
 * A restore refused because what the deletion belonged to is gone: the deletions in the trash
 * that hold it, to restore first. Empty when it was purged.
 */
export const TRASH_RESTORE_REQUIRES = "restore_requires";

export type TrashEntry = z.infer<typeof TrashEntrySchema>;

export type LibraryCommand = z.infer<typeof LibraryCommandSchema>;
export type LibraryCommandEnvelope = z.infer<typeof LibraryCommandEnvelopeSchema>;
export type LibraryCommandReceipt = z.infer<typeof LibraryCommandReceiptSchema>;

import { z } from "zod";

import {
  ArtistCreditInputSchema,
  ArtistCreditsInputSchema,
  ArtistCreditsSchema,
} from "../library/credits.ts";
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
  LYRICS_MAX_LENGTH,
  TAG_NAME_MAX_LENGTH,
  lineInput,
  optionalLineInput,
  textInput,
} from "../text/text.ts";

// Command text inputs are normalized on parse; see `text.ts`.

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

const PlaylistDeleteCommandSchema = z.object({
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

const TitleLanguagePatchSchema = LanguageTagSchema.nullable()
  .optional()
  .describe(
    "BCP 47 tag of the language the title is written in, such as ja; not that of the lyrics or vocals. Null follows the album for a track, else guesses it from the text.",
  );

export const TrackUpdateCommandSchema = z.object({
  type: z.literal("track.update"),
  trackId: TrackIdSchema,
  patch: z
    .object({
      title: lineInput().optional(),
      sortTitle: optionalLineInput().nullable().optional(),
      titleLanguage: TitleLanguagePatchSchema,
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

const TrackDeleteCommandSchema = z.object({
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
      titleLanguage: TitleLanguagePatchSchema,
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

const AlbumDeleteCommandSchema = z.object({
  type: z.literal("album.delete"),
  albumId: AlbumIdSchema,
});

/** Fields shared by the album merge preview request and the merge command. */
export const albumMergeFields = {
  sourceAlbumId: AlbumIdSchema.describe("ID of the album to merge and delete."),
  targetAlbumId: AlbumIdSchema.describe(
    "ID of the target album that retains all merged tracks, images, and tags.",
  ),
  discNumbers: z
    .array(
      z.object({
        from: z.int().positive(),
        to: z.int().positive(),
      }),
    )
    .refine(
      (changes) => new Set(changes.map(({ from }) => from)).size === changes.length,
      "Duplicate disc",
    )
    .default([])
    .describe(
      "Disc number remappings for the source album's tracks, titles, and catalog numbers: `from` is the source disc number and `to` is the target disc number. Unlisted discs keep their original number, so omit this only when combining tracks onto the same disc.",
    ),
};

const albumsDiffer = (merge: { sourceAlbumId: string; targetAlbumId: string }) =>
  merge.sourceAlbumId !== merge.targetAlbumId;

export const AlbumMergeRequestSchema = z
  .object(albumMergeFields)
  .refine(albumsDiffer, "Albums must differ");

export type AlbumMergeRequest = z.infer<typeof AlbumMergeRequestSchema>;

export const AlbumMergeCommandSchema = z
  .object({
    type: z.literal("album.merge"),
    ...albumMergeFields,
  })
  .refine(albumsDiffer, "Albums must differ");

export const ArtistUpdateCommandSchema = z.object({
  type: z.literal("artist.update"),
  artistId: ArtistIdSchema,
  patch: z
    .object({
      name: lineInput().optional(),
      aliases: AliasesInputSchema.optional(),
      sortName: optionalLineInput().nullable().optional(),
      nameLanguage: LanguageTagSchema.nullable()
        .optional()
        .describe(
          "BCP 47 tag of the language the name is written in, such as ja; null to guess it from the text.",
        ),
      description: textInput().optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty"),
});

const ArtistDeleteCommandSchema = z.object({
  type: z.literal("artist.delete"),
  artistId: ArtistIdSchema,
});

/** Fields shared by the artist merge preview request and the merge command. */
const artistMergeFields = {
  sourceArtistId: ArtistIdSchema,
  targetArtistId: ArtistIdSchema,
  /** Keep the source artist's name as `creditedAs` on credits that had none (default true). */
  preserveCreditedAs: z.boolean().optional(),
};

const artistsDiffer = (merge: { sourceArtistId: string; targetArtistId: string }) =>
  merge.sourceArtistId !== merge.targetArtistId;

export const ArtistMergeRequestSchema = z
  .object(artistMergeFields)
  .refine(artistsDiffer, "Artists must differ");

export const ArtistMergeCommandSchema = z
  .object({
    type: z.literal("artist.merge"),
    ...artistMergeFields,
  })
  .refine(artistsDiffer, "Artists must differ");

const splitCredit = ArtistCreditInputSchema.shape;

/** One replacement artist entry when splitting a combined artist. */
export const ArtistSplitPartSchema = z.object({
  artistId: ArtistIdSchema,
  createName: lineInput()
    .optional()
    .describe("Creates a new artist with this name and artistId; omit for an existing artist."),
  role: splitCredit.role
    .unwrap()
    .optional()
    .describe(
      "Role of this artist, such as featured or vocalist, where the split credit is primary or featured; omit to inherit the split credit's role. Where the split credit has another role (e.g., composer), primary/featured parts inherit that role, parts with role `other` (e.g., an affiliation) are added as they are, and parts with any other role are left out.",
    ),
  roleLabel: splitCredit.roleLabel.unwrap().optional(),
  creditedAs: splitCredit.creditedAs.unwrap().optional(),
  leadingJoin: splitCredit.leadingJoin.unwrap().optional(),
});

export type ArtistSplitPart = z.infer<typeof ArtistSplitPartSchema>;

export const artistSplitFields = {
  sourceArtistId: ArtistIdSchema,
  creditedAs: z
    .array(z.string().min(1).nullable())
    .min(1)
    .max(LIMITS.credits)
    .default([null])
    .describe(
      "Exact creditedAs values of source credits to split (null matches credits without creditedAs). Other credits remain unchanged. Default [null].",
    ),
  parts: z
    .array(ArtistSplitPartSchema)
    .min(2)
    .max(LIMITS.credits)
    .describe(
      "Replacement artists in order. The first part inherits the split credit's role and leadingJoin.",
    ),
};

/** Validates cross-field artist split constraints that cannot be expressed on individual fields. */
export function checkArtistSplit(
  { sourceArtistId, parts }: { sourceArtistId: string; parts: readonly ArtistSplitPart[] },
  context: z.RefinementCtx,
): void {
  const issue = (index: number, field: string, message: string) => {
    context.addIssue({ code: "custom", path: ["parts", index, field], message });
  };
  const seen = new Set<string>([sourceArtistId]);
  for (const [index, { artistId }] of parts.entries()) {
    if (seen.has(artistId)) {
      issue(index, "artistId", "Artists must differ");
    }
    seen.add(artistId);
  }
  for (const field of ["role", "leadingJoin"] as const) {
    if (parts[0]?.[field] != null) {
      issue(0, field, "The first part keeps this from the split credit");
    }
  }
}

export const ArtistSplitRequestSchema = z.object(artistSplitFields).superRefine(checkArtistSplit);

export type ArtistSplitRequest = z.infer<typeof ArtistSplitRequestSchema>;

export const ArtistSplitCommandSchema = z
  .object({ type: z.literal("artist.split"), ...artistSplitFields })
  .superRefine(checkArtistSplit);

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

const ImageDeleteCommandSchema = z.object({
  type: z.literal("image.delete"),
  imageId: ImageIdSchema,
});

export const ImageRoleReplaceCommandSchema = z.object({
  type: z.literal("image.role.replace"),
  owner: ImageOwnerSchema,
  role: ImageRoleSchema,
  imageId: ImageIdSchema.nullable(),
});

const ArtworkClearCommandSchema = z.object({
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

const AttachmentDeleteCommandSchema = z.object({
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

const TagDeleteCommandSchema = z.object({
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
  ArtistSplitCommandSchema,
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

export type LibraryCommand = z.infer<typeof LibraryCommandSchema>;

export const LibraryCommandEnvelopeSchema = z.object({
  commandId: MutationIdSchema,
  userId: UserIdSchema,
  baseRevision: RevisionSchema,
  createdAt: TimestampSchema,
  command: LibraryCommandSchema,
});

export type LibraryCommandEnvelope = z.infer<typeof LibraryCommandEnvelopeSchema>;

export const LibraryCommandReceiptSchema = z.object({
  commandId: MutationIdSchema,
  outcome: z.enum(["applied", "duplicate", "conflict", "rejected"]),
  revision: RevisionSchema,
  eventIds: z.array(z.string().min(1)),
  errorCode: z.string().min(1).nullable(),
});

export type LibraryCommandReceipt = z.infer<typeof LibraryCommandReceiptSchema>;

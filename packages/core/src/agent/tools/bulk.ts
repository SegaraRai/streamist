import { z } from "zod";

import { MatchTracksResponseSchema } from "../../api/api.ts";
import { SEARCH_QUERY_MAX_LENGTH } from "../../library/search.ts";
import { LIMITS } from "../../limits.ts";
import {
  AlbumMergePreviewSchema,
  ArtistSplitPreviewSchema,
  TrackBatchPreviewSchema,
} from "../../management/change-previews.ts";
import {
  ArtistMergePreviewSchema,
  ArtistSplitPartSchema,
  ArtistSplitRequestSchema,
  TrackBatchPatchSchema,
  TrackBatchUpdateCommandSchema,
  albumMergeFields,
  artistSplitFields,
  type AlbumMergeRequest,
  type ArtistSplitRequest,
} from "../../management/management.ts";
import { ArtistIdSchema } from "../../primitives.ts";
import {
  answerData,
  assertOk,
  data,
  err,
  ok,
  type AgentClient,
  type AgentToolResult,
} from "../client.ts";
import { FOLLOW_POLICY, baseRevisionInput, pageLimit, tool, type HandlersOf } from "../tool.ts";

const encoder = new TextEncoder();

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

const artistPair = {
  sourceArtistId: ArtistIdSchema.describe("ID of the artist to merge and delete."),
  targetArtistId: ArtistIdSchema.describe(
    "ID of the target artist that retains all merged credits, aliases, and images.",
  ),
};

/** Shared input fields for selecting tracks and specifying a batch-update patch. */
const trackBatch = {
  trackIds: TrackBatchUpdateCommandSchema.shape.trackIds.optional(),
  query: z
    .string()
    .trim()
    .min(1)
    .max(SEARCH_QUERY_MAX_LENGTH)
    .optional()
    .describe(
      "Query string to select tracks instead of trackIds; supports tag: filters as in search_library.",
    ),
  patch: TrackBatchPatchSchema.strict(),
};

const lineChanged = ({
  before,
  after,
}: Record<"before" | "after", { artistLine: string }>): boolean =>
  before.artistLine !== after.artistLine;

const preserveCreditedAsInput = z
  .boolean()
  .optional()
  .describe(
    "Keep the source artist's name as creditedAs on moved credits that had none. Default true.",
  );

const splitSource = ArtistIdSchema.describe(
  'ID of the combined artist entry to split, such as "A feat. B".',
);

export const bulkTools = {
  preview_artist_merge: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Dry run only. Review the artist that would be deleted, resulting aliases, changed credits and moved images. Source description and sort name are not copied. Page through changes before confirming. " +
      FOLLOW_POLICY,
    input: {
      ...artistPair,
      preserveCreditedAs: preserveCreditedAsInput,
      offset: z.int().nonnegative().optional(),
      limit: pageLimit,
    },
  }),
  merge_artists: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Delete the source artist and transfer credits, aliases and images to the target. Confirm the preview with the user first. Preview again on conflict.",
    input: {
      ...artistPair,
      preserveCreditedAs: preserveCreditedAsInput,
      baseRevision: baseRevisionInput,
      previewKey: z
        .string()
        .length(43)
        .describe(
          "previewKey from preview_artist_merge with the same artists and preserveCreditedAs.",
        ),
    },
  }),
  preview_artist_split: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      'Dry run only. Preview replacing credits for a combined artist entry ("A feat. B & C", "Character (CV. Actor)") with individual artist credits in place. Put exact separators in leadingJoin (e.g., " feat." or " & "). Read the credits guide via read_guide for parenthetical text and uncredited vocalists. Search for existing artists first; specify createName instead of artistId only for new artists. creditedAs in the result lists each credited spelling; pass the spellings to include. Changes that alter artistLine appear first (a clean split usually alters none). Check conflicts for existing artists. leftOutOf lists roles of the split credits (e.g., composer) to which an artist will not be added; tell the user when it is not empty. Then pass the returned parts and creditedAs to split_artist. ' +
      FOLLOW_POLICY,
    input: {
      sourceArtistId: splitSource,
      creditedAs: artistSplitFields.creditedAs,
      parts: z
        .array(
          ArtistSplitPartSchema.extend({
            artistId: ArtistIdSchema.optional().describe(
              "Omit when creating a new artist via createName.",
            ),
          }),
        )
        .min(2)
        .max(LIMITS.credits)
        .describe(artistSplitFields.parts.description!),
      offset: z.int().nonnegative().optional(),
      limit: pageLimit,
    },
  }),
  split_artist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Replace credits for a combined artist with individual artist credits, create any new artists, and delete the source artist if no longer referenced. There is no undo. Confirm the preview with the user first, and re-run preview_artist_split on conflict.",
    input: {
      sourceArtistId: splitSource,
      creditedAs: artistSplitFields.creditedAs,
      parts: artistSplitFields.parts,
      baseRevision: baseRevisionInput,
      previewKey: z
        .string()
        .length(43)
        .describe("previewKey from preview_artist_split with the same creditedAs and parts."),
    },
  }),
  preview_album_merge: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Dry run only. Preview the album to be deleted, tracks and images to move, images that lose their role, and resulting tags, release date, description, and discs of the target album. Tags from both albums are combined and inherited by all target tracks (including existing ones). Source titles and credits are not copied; lostDiscs (source disc titles and catalog numbers that conflict with the target's metadata for the same disc number) and deletedArtists are removed. Set discNumbers when merging separate discs of one release. Page through moves before confirming. " +
      FOLLOW_POLICY,
    input: {
      ...albumMergeFields,
      offset: z.int().nonnegative().optional(),
      limit: pageLimit,
    },
  }),
  merge_albums: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Move the tracks and images of the source album to the target and delete the source. There is no undo. Confirm the preview with the user first. Preview again on conflict.",
    input: {
      ...albumMergeFields,
      baseRevision: baseRevisionInput,
      previewKey: z
        .string()
        .length(43)
        .describe("previewKey from preview_album_merge with the same albums and discNumbers."),
    },
  }),
  preview_batch_update: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Dry run only. Preview which tracks batch_update_tracks would select for the given trackIds or query and patch, showing before/after field values and any deletedArtists that would lose all credits and be deleted. Pass the returned revision as baseRevision to reject the edit if the library changes before execution.",
    input: {
      ...trackBatch,
      offset: z.int().nonnegative().optional(),
      limit: pageLimit,
    },
  }),
  batch_update_tracks: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Apply one edit atomically to multiple tracks: add/remove tags, set genre or release date, or replace credits. Select tracks via trackIds or query. A query matches tracks containing the text in their title or an artist name (case- and width-insensitive only, excluding fuzzy spellings or phonetic readings that search_library matches); pass explicit trackIds to include those. There is no undo: run preview_batch_update first to verify query matches. " +
      FOLLOW_POLICY,
    input: {
      ...trackBatch,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function bulkHandlers(client: AgentClient): HandlersOf<typeof bulkTools> {
  const { request, send, apply, runtime } = client;

  /** Computes the digest binding this caller's merge parameters and revision to a prior preview. */
  const mergeKey = (
    type: "artist.merge" | "album.merge",
    source: string,
    target: string,
    revision: number,
    ...options: unknown[]
  ) => digest(JSON.stringify([type, source, target, revision, ...options, runtime.previewSecret]));

  const albumMergeKey = (
    { sourceAlbumId, targetAlbumId, discNumbers }: AlbumMergeRequest,
    revision: number,
  ) =>
    mergeKey(
      "album.merge",
      sourceAlbumId,
      targetAlbumId,
      revision,
      discNumbers.map(({ from, to }) => [from, to]).toSorted(([a = 0], [b = 0]) => a - b),
    );

  /** Computes the digest binding every field of a split to a prior preview. */
  const splitKey = (split: ArtistSplitRequest, revision: number) =>
    digest(
      JSON.stringify([
        "artist.split",
        split.sourceArtistId,
        split.creditedAs,
        split.parts.map((part) => Object.entries(part).toSorted(([a], [b]) => (a < b ? -1 : 1))),
        revision,
        runtime.previewSecret,
      ]),
    );

  /** Requests a change preview, converting HTTP 422 responses into structured rejection results. */
  async function preview<T>(
    schema: z.ZodType<T>,
    path: string,
    body?: unknown,
  ): Promise<{ preview: T } | { refusal: AgentToolResult }> {
    const response = await send(path, body ? "POST" : "GET", body);
    if (response.status === 422) {
      const { error } = z
        .object({
          error: z.object({
            message: z.string(),
          }),
        })
        .parse(await response.json());
      return {
        refusal: err({
          outcome: "rejected",
          errorCode: error.message,
        }),
      };
    }
    assertOk(response);
    return {
      preview: answerData(await response.json(), schema),
    };
  }

  /**
   * Resolves target track IDs from explicit IDs or a query, along with the library revision used
   * for query resolution.
   */
  async function chosenTracks({
    trackIds,
    query,
  }: {
    trackIds?: readonly string[] | undefined;
    query?: string | undefined;
  }): Promise<
    | {
        trackIds: readonly string[];
        revision: number | null;
      }
    | {
        refusal: AgentToolResult;
      }
  > {
    if (Boolean(trackIds) === Boolean(query)) {
      return {
        refusal: err({
          error: "Provide either trackIds or query",
        }),
      };
    }
    if (!query) {
      return {
        trackIds: trackIds!,
        revision: null,
      };
    }
    const {
      revision,
      total,
      trackIds: matches,
    } = data(
      MatchTracksResponseSchema.parse(
        await request(`/library/tracks/matching?${String(new URLSearchParams({ query }))}`),
      ),
    );
    if (total > LIMITS.playlistTracks) {
      return {
        refusal: err({
          error: `Query matched ${String(total)} tracks; narrow it to at most ${String(LIMITS.playlistTracks)}`,
          matched: total,
          revision,
        }),
      };
    }
    return {
      trackIds: matches,
      revision,
    };
  }

  return {
    async preview_artist_merge({
      sourceArtistId,
      targetArtistId,
      preserveCreditedAs = true,
      offset = 0,
      limit = 25,
    }) {
      const params = new URLSearchParams({
        sourceArtistId,
        targetArtistId,
      });
      if (!preserveCreditedAs) {
        params.set("preserveCreditedAs", "false");
      }
      const impact = ArtistMergePreviewSchema.parse(
        await request("/manage/library/artist-merge-preview?" + params),
      );
      if (
        impact.removedArtist.id !== sourceArtistId ||
        impact.retainedArtist.id !== targetArtistId
      ) {
        return err({
          outcome: "invalid_preview",
        });
      }
      const { revision, removedArtist, retainedArtist, albums, tracks, images } = impact;
      const changes = [
        ...albums.map((album) => ({ album })),
        ...tracks.map((track) => ({ track })),
        ...images.map((image) => ({ image })),
      ];
      return ok({
        revision,
        removedArtist,
        retainedArtist,
        counts: {
          albums: albums.length,
          tracks: tracks.length,
          images: images.length,
        },
        changes: changes.slice(offset, offset + limit),
        nextOffset: offset + limit < changes.length ? offset + limit : null,
        ...(runtime.scopes.has("library:write")
          ? {
              previewKey: await mergeKey(
                "artist.merge",
                sourceArtistId,
                targetArtistId,
                revision,
                preserveCreditedAs,
              ),
            }
          : {}),
      });
    },

    async merge_artists({
      sourceArtistId,
      targetArtistId,
      preserveCreditedAs = true,
      baseRevision,
      previewKey,
    }) {
      if (
        previewKey !==
        (await mergeKey(
          "artist.merge",
          sourceArtistId,
          targetArtistId,
          baseRevision,
          preserveCreditedAs,
        ))
      ) {
        return err({
          outcome: "preview_required",
        });
      }
      return apply(baseRevision, {
        type: "artist.merge",
        sourceArtistId,
        targetArtistId,
        preserveCreditedAs,
      });
    },

    async preview_artist_split({ sourceArtistId, creditedAs, parts, offset = 0, limit = 25 }) {
      if (parts.some(({ artistId, createName }) => Boolean(artistId) === Boolean(createName))) {
        return err({
          error: "Give each part either artistId or createName",
        });
      }
      const split = ArtistSplitRequestSchema.safeParse({
        sourceArtistId,
        creditedAs,
        parts: parts.map((part) => ({ ...part, artistId: part.artistId ?? runtime.newId() })),
      });
      if (!split.success) {
        return err({
          error: z.prettifyError(split.error),
        });
      }
      const answer = await preview(
        ArtistSplitPreviewSchema,
        "/manage/library/artist-split-preview",
        split.data,
      );
      if ("refusal" in answer) {
        return answer.refusal;
      }
      const { revision, sourceArtist, artists, albums, tracks, ...impact } = answer.preview;
      const changes = [
        ...albums.map((album) => ({ lineChanged: lineChanged(album), album })),
        ...tracks.map((track) => ({ lineChanged: lineChanged(track), track })),
      ].toSorted((left, right) => Number(right.lineChanged) - Number(left.lineChanged));
      return ok({
        revision,
        sourceArtist,
        creditedAs: impact.creditedAs,
        artists,
        counts: {
          albums: albums.length,
          tracks: tracks.length,
          artistLinesChanged: changes.filter((change) => change.lineChanged).length,
        },
        changes: changes.slice(offset, offset + limit),
        nextOffset: offset + limit < changes.length ? offset + limit : null,
        parts: split.data.parts,
        ...(runtime.scopes.has("library:write")
          ? { previewKey: await splitKey(split.data, revision) }
          : {}),
      });
    },

    async split_artist({ baseRevision, previewKey, ...split }) {
      if (previewKey !== (await splitKey(split, baseRevision))) {
        return err({
          outcome: "preview_required",
        });
      }
      return apply(baseRevision, {
        ...split,
        type: "artist.split",
      });
    },

    async preview_album_merge({ offset = 0, limit = 25, ...merge }) {
      const answer = await preview(
        AlbumMergePreviewSchema,
        "/manage/library/album-merge-preview",
        merge,
      );
      if ("refusal" in answer) {
        return answer.refusal;
      }
      const { revision, removedAlbum, retainedAlbum, lostDiscs, tracks, images, deletedArtists } =
        answer.preview;
      if (removedAlbum.id !== merge.sourceAlbumId || retainedAlbum.id !== merge.targetAlbumId) {
        return err({
          outcome: "invalid_preview",
        });
      }
      const moves = [
        ...tracks.map((track) => ({
          track,
        })),
        ...images.map((image) => ({
          image,
        })),
      ];
      return ok({
        revision,
        removedAlbum,
        retainedAlbum,
        lostDiscs,
        deletedArtists,
        counts: {
          tracks: tracks.length,
          images: images.length,
        },
        moves: moves.slice(offset, offset + limit),
        nextOffset: offset + limit < moves.length ? offset + limit : null,
        ...(runtime.scopes.has("library:write")
          ? {
              previewKey: await albumMergeKey(merge, revision),
            }
          : {}),
      });
    },

    async merge_albums({ baseRevision, previewKey, ...merge }) {
      if (previewKey !== (await albumMergeKey(merge, baseRevision))) {
        return err({
          outcome: "preview_required",
        });
      }
      return apply(baseRevision, {
        type: "album.merge",
        ...merge,
      });
    },

    async preview_batch_update({ trackIds, query, patch, offset = 0, limit = 25 }) {
      const chosen = await chosenTracks({
        trackIds,
        query,
      });
      if ("refusal" in chosen) {
        return chosen.refusal;
      }
      if (chosen.trackIds.length === 0) {
        return ok({
          revision: chosen.revision,
          counts: {
            tracks: 0,
            changed: 0,
          },
          deletedArtists: [],
          tracks: [],
          nextOffset: null,
        });
      }
      const answer = await preview(TrackBatchPreviewSchema, "/manage/library/track-batch-preview", {
        trackIds: chosen.trackIds,
        patch,
      });
      if ("refusal" in answer) {
        return answer.refusal;
      }
      const { revision, tracks, deletedArtists } = answer.preview;
      // Reject if the library revision changed between query resolution and preview.
      if (chosen.revision !== null && chosen.revision !== revision) {
        return err({
          outcome: "conflict",
          revision,
        });
      }
      return ok({
        revision,
        counts: {
          tracks: tracks.length,
          changed: tracks.filter(({ after }) => Object.keys(after).length > 0).length,
        },
        deletedArtists,
        tracks: tracks.slice(offset, offset + limit),
        nextOffset: offset + limit < tracks.length ? offset + limit : null,
      });
    },

    async batch_update_tracks({ trackIds, query, baseRevision, patch }) {
      const chosen = await chosenTracks({
        trackIds,
        query,
      });
      if ("refusal" in chosen) {
        return chosen.refusal;
      }
      if (chosen.trackIds.length === 0) {
        return ok({
          matched: 0,
          updated: 0,
          revision: chosen.revision,
        });
      }
      const applied = await apply(baseRevision, {
        type: "track.batchUpdate",
        trackIds: chosen.trackIds,
        patch,
      });
      if (applied.isError) {
        return applied;
      }
      return ok({
        ...(applied.value as Record<string, unknown>),
        matchedTrackIds: chosen.trackIds,
      });
    },
  };
}

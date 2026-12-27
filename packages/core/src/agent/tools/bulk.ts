import { z } from "zod";

import { SEARCH_QUERY_MAX_LENGTH, tracksToEdit } from "../../library/search.ts";
import { LIMITS } from "../../limits.ts";
import {
  AlbumMergePreviewSchema,
  TrackBatchPreviewSchema,
} from "../../management/change-previews.ts";
import {
  ArtistMergePreviewSchema,
  TrackBatchPatchSchema,
  TrackBatchUpdateCommandSchema,
} from "../../management/management.ts";
import { AlbumIdSchema, ArtistIdSchema } from "../../primitives.ts";
import {
  answerData,
  assertOk,
  err,
  ok,
  type AgentClient,
  type AgentToolResult,
} from "../client.ts";
import { baseRevisionInput, pageLimit, tool, type HandlersOf } from "../tool.ts";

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

const albumPair = {
  sourceAlbumId: AlbumIdSchema.describe("ID of the album to merge and delete."),
  targetAlbumId: AlbumIdSchema.describe(
    "ID of the target album that retains all merged tracks, images, and tags.",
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

const preserveCreditedAsInput = z
  .boolean()
  .optional()
  .describe(
    "Keep the source artist's name as creditedAs on moved credits that had none. Default true.",
  );

export const bulkTools = {
  preview_artist_merge: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Dry run only. Review the artist that would be deleted, resulting aliases, changed credits and moved images. Source description and sort name are not copied. Page through changes before confirming.",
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
  preview_album_merge: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Dry run only. Preview the album to be deleted, tracks and images to move, images that lose their role, and resulting tags, release date, description, and discs of the target album. Tags from both albums are combined and inherited by all target tracks (including existing ones). Source titles and credits are not copied; lostDiscs and deletedArtists are removed. Page through moves before confirming.",
    input: {
      ...albumPair,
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
      ...albumPair,
      baseRevision: baseRevisionInput,
      previewKey: z
        .string()
        .length(43)
        .describe("previewKey from preview_album_merge with the same albums."),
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
      "Apply one edit atomically to multiple tracks: add/remove tags, set genre or release date, or replace credits. Select tracks via trackIds or query. A query matches tracks containing the text in their title or an artist name (case- and width-insensitive only, excluding fuzzy spellings or phonetic readings that search_library matches); pass explicit trackIds to include those. There is no undo: run preview_batch_update first to verify query matches.",
    input: {
      ...trackBatch,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function bulkHandlers(client: AgentClient): HandlersOf<typeof bulkTools> {
  const { request, send, snapshot, apply, runtime } = client;

  /** Computes the digest binding this caller's merge parameters and revision to a prior preview. */
  const mergeKey = (
    type: "artist.merge" | "album.merge",
    source: string,
    target: string,
    revision: number,
    ...options: boolean[]
  ) => digest(JSON.stringify([type, source, target, revision, ...options, runtime.previewSecret]));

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
   * Resolves target track IDs from explicit IDs or a query, along with the snapshot revision used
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
    const { entities, revision } = await snapshot();
    const matches = tracksToEdit(entities, query);
    if (matches.length > LIMITS.playlistTracks) {
      return {
        refusal: err({
          error: `Query matched ${String(matches.length)} tracks; narrow it to at most ${String(LIMITS.playlistTracks)}`,
          matched: matches.length,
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

    async preview_album_merge({ sourceAlbumId, targetAlbumId, offset = 0, limit = 25 }) {
      const params = new URLSearchParams({
        sourceAlbumId,
        targetAlbumId,
      });
      const answer = await preview(
        AlbumMergePreviewSchema,
        "/manage/library/album-merge-preview?" + params,
      );
      if ("refusal" in answer) {
        return answer.refusal;
      }
      const { revision, removedAlbum, retainedAlbum, lostDiscs, tracks, images, deletedArtists } =
        answer.preview;
      if (removedAlbum.id !== sourceAlbumId || retainedAlbum.id !== targetAlbumId) {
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
              previewKey: await mergeKey("album.merge", sourceAlbumId, targetAlbumId, revision),
            }
          : {}),
      });
    },

    async merge_albums({ sourceAlbumId, targetAlbumId, baseRevision, previewKey }) {
      if (
        previewKey !== (await mergeKey("album.merge", sourceAlbumId, targetAlbumId, baseRevision))
      ) {
        return err({
          outcome: "preview_required",
        });
      }
      return apply(baseRevision, {
        type: "album.merge",
        sourceAlbumId,
        targetAlbumId,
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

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
import { type AgentClient, type AgentToolResult, err, ok } from "../client.ts";
import { type HandlersOf, baseRevisionInput, pageLimit, tool } from "../tool.ts";

const encoder = new TextEncoder();

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

const artistPair = {
  sourceArtistId: ArtistIdSchema.describe("The artist to delete."),
  targetArtistId: ArtistIdSchema.describe("The artist that keeps everything."),
};

const albumPair = {
  sourceAlbumId: AlbumIdSchema.describe("The album to delete."),
  targetAlbumId: AlbumIdSchema.describe("The album that keeps everything."),
};

/** What chooses the tracks of an edit of many, and the edit. */
const trackBatch = {
  trackIds: TrackBatchUpdateCommandSchema.shape.trackIds.optional(),
  query: z
    .string()
    .trim()
    .min(1)
    .max(SEARCH_QUERY_MAX_LENGTH)
    .optional()
    .describe("Selects the tracks instead of trackIds; tag: filters work as in search_library."),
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
      "Dry run only. Review the album that would be deleted, the tracks and images that move, images that lose their role, and the tags, release date, description and discs of the album that stays. Its tags become those of both albums and apply to all its tracks, those it has already included. Titles and credits of the source are not copied; lostDiscs and deletedArtists go with it. Page through moves before confirming.",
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
      "Dry run only. See which tracks batch_update_tracks would choose with the same trackIds or query and patch, and the fields that would change, before and after. deletedArtists would be left without a credit and deleted. Then pass its revision as baseRevision, so that the edit is refused if anything changed since.",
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
      "Apply the same edit to multiple tracks in one atomic step: add or remove tags, set genre or release date, or replace credits. Select tracks with either trackIds or query. A query changes every track that has it in its title or an artist name, regardless of width and case only: it leaves out what search_library also finds, such as other spellings and readings. To change those too, pass the trackIds of the search results you checked. There is no undo: see with preview_batch_update what a query chooses.",
    input: {
      ...trackBatch,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function bulkHandlers(client: AgentClient): HandlersOf<typeof bulkTools> {
  const { request, snapshot, apply, runtime } = client;

  /** Proves that this caller was shown the preview of exactly this merge at this revision. */
  const mergeKey = (
    type: "artist.merge" | "album.merge",
    source: string,
    target: string,
    revision: number,
    ...options: boolean[]
  ) => digest(JSON.stringify([type, source, target, revision, ...options, runtime.previewSecret]));

  /** Asks for a preview, or gives the reason why the change itself would be refused. */
  async function preview<T>(
    schema: z.ZodType<T>,
    path: string,
    body?: unknown,
  ): Promise<{ preview: T } | { refusal: AgentToolResult }> {
    const response = await runtime.fetch(path, {
      method: body ? "POST" : "GET",
      ...(body
        ? {
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }
        : {}),
    });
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
    if (!response.ok) {
      throw new Error("Streamist HTTP " + response.status);
    }
    const answer = z
      .object({
        ok: z.literal(true),
        data: schema,
      })
      .parse(await response.json());
    return {
      preview: answer.data,
    };
  }

  /**
   * The tracks that an edit of many is for, given by their IDs or by a query, with the revision
   * that a query chose them at.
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
      // The query may choose others by now.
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

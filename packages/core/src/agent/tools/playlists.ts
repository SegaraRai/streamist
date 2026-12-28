import {
  PlaylistCreateCommandSchema,
  PlaylistEntriesRemoveCommandSchema,
  PlaylistEntriesReorderCommandSchema,
  PlaylistTracksAddCommandSchema,
  PlaylistUpdateCommandSchema,
} from "../../management/management.ts";
import { PlaylistIdSchema } from "../../primitives.ts";
import { err, ok, type AgentClient } from "../client.ts";
import {
  IN_THE_TRASH,
  asProfile,
  baseRevisionInput,
  commandFields,
  tool,
  type HandlersOf,
} from "../tool.ts";

export const playlistTools = {
  get_playlist: tool({
    scopes: ["library:read"],
    effect: "read",
    description: "Read a playlist with its ordered track IDs.",
    input: {
      playlistId: PlaylistIdSchema,
      ...asProfile,
    },
  }),
  create_playlist: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a playlist, optionally with ordered track IDs.",
    input: {
      ...PlaylistCreateCommandSchema.omit({ type: true, playlistId: true }).shape,
      baseRevision: baseRevisionInput,
    },
  }),
  update_playlist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Edit the playlist title or description.",
    input: {
      ...commandFields(PlaylistUpdateCommandSchema.shape),
      baseRevision: baseRevisionInput,
    },
  }),
  add_playlist_tracks: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Append tracks to a playlist. A track may appear more than once; each addition is a new entry.",
    input: {
      ...commandFields(PlaylistTracksAddCommandSchema.shape),
      baseRevision: baseRevisionInput,
    },
  }),
  remove_playlist_entries: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Remove entries (by playlist entry ID) from a playlist without deleting music.",
    input: {
      ...commandFields(PlaylistEntriesRemoveCommandSchema.shape),
      baseRevision: baseRevisionInput,
    },
  }),
  reorder_playlist_entry: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Move one entry within a playlist, before or after another entry.",
    input: {
      ...commandFields(PlaylistEntriesReorderCommandSchema.shape),
      baseRevision: baseRevisionInput,
    },
  }),
  delete_playlist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete a playlist and its images. Its tracks stay in the library. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      playlistId: PlaylistIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function playlistHandlers(client: AgentClient): HandlersOf<typeof playlistTools> {
  const { entities: read, apply, runtime } = client;

  return {
    async get_playlist({ playlistId }) {
      const { revision, entities } = await read([playlistId]);
      const playlist = entities.find((e) => e.entityType === "playlist" && e.id === playlistId);
      if (!playlist) {
        return err({
          revision,
          missing: true,
        });
      }
      return ok({
        revision,
        playlist,
      });
    },

    async create_playlist({ baseRevision, ...fields }) {
      const playlistId = runtime.newId();
      return apply(
        baseRevision,
        {
          ...fields,
          type: "playlist.create",
          playlistId,
        },
        playlistId,
      );
    },

    async update_playlist({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "playlist.update",
      });
    },

    async add_playlist_tracks({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "playlist.tracks.add",
      });
    },

    async remove_playlist_entries({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "playlist.entries.remove",
      });
    },

    async reorder_playlist_entry({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "playlist.entries.reorder",
      });
    },

    async delete_playlist({ baseRevision, playlistId }) {
      return apply(baseRevision, {
        type: "playlist.delete",
        playlistId,
      });
    },
  };
}

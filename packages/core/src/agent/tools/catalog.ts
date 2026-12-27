import {
  AlbumCreateCommandSchema,
  AlbumTagsMoveToTracksCommandSchema,
  AlbumUpdateCommandSchema,
  ArtistCreateCommandSchema,
  ArtistUpdateCommandSchema,
  TagCreateCommandSchema,
  TagUpdateCommandSchema,
  TrackUpdateCommandSchema,
} from "../../management/management.ts";
import { AlbumIdSchema, ArtistIdSchema, TagIdSchema, TrackIdSchema } from "../../primitives.ts";
import type { AgentClient } from "../client.ts";
import { FOLLOW_POLICY, IN_THE_TRASH, baseRevisionInput, tool, type HandlersOf } from "../tool.ts";

export const catalogTools = {
  create_artist: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a new artist with optional aliases.",
    input: ArtistCreateCommandSchema.omit({ type: true, artistId: true }).extend({
      baseRevision: baseRevisionInput,
    }).shape,
  }),
  update_artist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Edit an artist and their aliases.",
    input: {
      artistId: ArtistIdSchema,
      baseRevision: baseRevisionInput,
      patch: ArtistUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  delete_artist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete an unreferenced artist (not credited on any album or track) along with its images. Merge or update credits first if the artist is still referenced. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      artistId: ArtistIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
  create_album: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Create a new album (or separate edition). Must include at least one primary artist credit. " +
      FOLLOW_POLICY,
    input: AlbumCreateCommandSchema.omit({
      type: true,
      albumId: true,
    }).extend({
      baseRevision: baseRevisionInput,
    }).shape,
  }),
  update_album: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Update an album's metadata, including ordered credits, release date, discs, and tagIds. Setting tagIds replaces all album tags (which its tracks inherit). " +
      FOLLOW_POLICY,
    input: {
      albumId: AlbumIdSchema,
      baseRevision: baseRevisionInput,
      patch: AlbumUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  move_album_tags_to_tracks: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Atomically move specified tags from an album to every track on that album and remove them from the album, allowing per-track tag removal afterward.",
    input: {
      albumId: AlbumIdSchema,
      tagIds: AlbumTagsMoveToTracksCommandSchema.shape.tagIds,
      baseRevision: baseRevisionInput,
    },
  }),
  delete_album: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete an album along with its tracks, images, and stored files. Any artists left with no remaining credits are also deleted unless they have a description. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      albumId: AlbumIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
  update_track: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Update one track. Setting tagIds replaces the track's direct tags while album tags remain inherited. lyrics accepts plain text or timed LRC. On conflict, re-read and review changes before retrying. " +
      FOLLOW_POLICY,
    input: {
      trackId: TrackIdSchema,
      baseRevision: baseRevisionInput,
      patch: TrackUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  delete_track: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete a track and its files, and remove it from every playlist. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      trackId: TrackIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
  create_tag: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a tag. Names are unique regardless of case and width.",
    input: {
      name: TagCreateCommandSchema.shape.name,
      baseRevision: baseRevisionInput,
    },
  }),
  rename_tag: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Rename a tag. Existing album, track, and profile rule associations are preserved.",
    input: {
      tagId: TagIdSchema,
      baseRevision: baseRevisionInput,
      name: TagUpdateCommandSchema.shape.patch.shape.name,
    },
  }),
  delete_tag: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete a tag and remove it from every album and track. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      tagId: TagIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function catalogHandlers(client: AgentClient): HandlersOf<typeof catalogTools> {
  const { apply, runtime } = client;

  return {
    async create_artist({ baseRevision, ...fields }) {
      const artistId = runtime.newId();
      return apply(
        baseRevision,
        {
          ...fields,
          type: "artist.create",
          artistId,
        },
        artistId,
      );
    },

    async update_artist({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "artist.update",
      });
    },

    async delete_artist({ baseRevision, artistId }) {
      return apply(baseRevision, {
        type: "artist.delete",
        artistId,
      });
    },

    async create_album({ baseRevision, ...fields }) {
      const albumId = runtime.newId();
      return apply(
        baseRevision,
        {
          ...fields,
          type: "album.create",
          albumId,
        },
        albumId,
      );
    },

    async update_album({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "album.update",
      });
    },

    async move_album_tags_to_tracks({ baseRevision, albumId, tagIds }) {
      return apply(baseRevision, {
        type: "album.tags.moveToTracks",
        albumId,
        tagIds,
      });
    },

    async delete_album({ baseRevision, albumId }) {
      return apply(baseRevision, {
        type: "album.delete",
        albumId,
      });
    },

    async update_track({ trackId, baseRevision, patch }) {
      return apply(baseRevision, {
        type: "track.update",
        trackId,
        patch,
      });
    },

    async delete_track({ baseRevision, trackId }) {
      return apply(baseRevision, {
        type: "track.delete",
        trackId,
      });
    },

    async create_tag({ baseRevision, name }) {
      const tagId = runtime.newId();
      return apply(
        baseRevision,
        {
          type: "tag.create",
          tagId,
          name,
        },
        tagId,
      );
    },

    async rename_tag({ tagId, baseRevision, name }) {
      return apply(baseRevision, {
        type: "tag.update",
        tagId,
        patch: {
          name,
        },
      });
    },

    async delete_tag({ tagId, baseRevision }) {
      return apply(baseRevision, {
        type: "tag.delete",
        tagId,
      });
    },
  };
}

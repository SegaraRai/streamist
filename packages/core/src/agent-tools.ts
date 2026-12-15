import { z } from "zod";

import { ImageOwnerSchema } from "./entities.ts";
import {
  AlbumCreateCommandSchema,
  AlbumUpdateCommandSchema,
  ArtistCreateCommandSchema,
  ArtistUpdateCommandSchema,
  ImageRoleReplaceCommandSchema,
  PlaylistCreateCommandSchema,
  PlaylistEntriesRemoveCommandSchema,
  PlaylistEntriesReorderCommandSchema,
  PlaylistTracksAddCommandSchema,
  PlaylistUpdateCommandSchema,
  TagCreateCommandSchema,
  TagUpdateCommandSchema,
  TrackUpdateCommandSchema,
} from "./management.ts";
import { PlaybackCommandSchema } from "./playback.ts";
import {
  AlbumIdSchema,
  ArtistIdSchema,
  DeviceIdSchema,
  JobIdSchema,
  PlaylistIdSchema,
  RevisionSchema,
  Sha256Schema,
  SourceFileIdSchema,
  SourceIdSchema,
  TagIdSchema,
  TrackIdSchema,
} from "./primitives.ts";
import { imageMediaTypes } from "./upload-formats.ts";

/**
 * What a caller must be allowed to do to be offered a tool: read the library, control playback,
 * edit the library, or edit it and upload files.
 */
export type AgentToolAccess = "read" | "playback" | "edit" | "uploads";

export interface AgentTool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  access: AgentToolAccess;
  description: string;
  /** Reads only; otherwise it changes the library or playback. */
  readOnly: boolean;
  /** For a change: whether it overwrites or removes data. Left out where not yet declared. */
  destructive?: boolean;
  input: Shape;
}

function tool<const Shape extends z.ZodRawShape>(definition: AgentTool<Shape>) {
  return definition;
}

/** The fields of a library command, without its type, that a tool takes as input. */
function commandFields<Shape extends { type: z.ZodType }>(shape: Shape): Omit<Shape, "type"> {
  const { type: _, ...fields } = shape;
  return fields;
}

const pageLimit = z.int().min(1).max(100).optional();
const artistPair = { sourceArtistId: ArtistIdSchema, targetArtistId: ArtistIdSchema };

/**
 * The tools that agents use on a library, shared by the MCP endpoint and WebMCP in the web app so
 * both offer the same names, descriptions and inputs. Each surface runs them its own way, with
 * the same validation and authorization as the UI. Listed in the order agents see them.
 */
export const AGENT_TOOLS = {
  list_jobs: tool({
    access: "read",
    readOnly: true,
    description: "Recent library jobs, newest first. Follow nextCursor for older imports.",
    input: { cursor: z.string().optional(), limit: pageLimit },
  }),
  get_job: tool({
    access: "read",
    readOnly: true,
    description:
      "Get processing status, files and current track IDs for a job. Track revisions are not library revisions.",
    input: { jobId: JobIdSchema },
  }),
  search_library: tool({
    access: "read",
    readOnly: true,
    description:
      'Search titles and names. Narrow by tags with tag:name, tag:"two words" or -tag:name. Returns compact results and a library revision for edits.',
    input: {
      query: z.string().trim().min(1),
      kind: z.enum(["artist", "album", "playlist", "track"]).optional(),
      offset: z.int().nonnegative().optional(),
      limit: pageLimit,
    },
  }),
  list_tags: tool({
    access: "read",
    readOnly: true,
    description:
      "List tags with how many albums and tracks carry each directly. Tracks also inherit their album's tags.",
    input: {},
  }),
  get_tracks: tool({
    access: "read",
    readOnly: true,
    description: "Read tracks in requested order. Use revision as baseRevision for edits.",
    input: { trackIds: z.array(TrackIdSchema).min(1).max(100) },
  }),
  get_track_details: tool({
    access: "read",
    readOnly: true,
    description:
      "Read a track's comment, lyrics and original file tags, which get_tracks leaves out.",
    input: { trackId: TrackIdSchema },
  }),
  get_collection: tool({
    access: "read",
    readOnly: true,
    description: "Read an album or artist with its credits, aliases and matching track IDs.",
    input: {
      id: z.union([ArtistIdSchema, AlbumIdSchema]),
      kind: z.enum(["artist", "album"]),
    },
  }),
  list_images: tool({
    access: "read",
    readOnly: true,
    description:
      "List images and their assigned roles for one album, artist or playlist. Use revision for set_image_role.",
    input: { owner: ImageOwnerSchema },
  }),
  get_media_links: tool({
    access: "read",
    readOnly: true,
    description:
      "Create temporary download URLs (about 15 minutes) for tracks, images, or every track of an album, artist or playlist. GET each URL without Authorization; it downloads as an attachment. quality original is the uploaded file, encoded is the transcoded download. Keep URLs private.",
    input: {
      ids: z.array(z.string().min(1).max(128)).min(1).max(100),
      quality: z.enum(["original", "encoded"]).optional(),
      includeArtwork: z.boolean().optional(),
    },
  }),
  preview_artist_merge: tool({
    access: "read",
    readOnly: true,
    description:
      "Dry run only. Review the artist that would be deleted, resulting aliases, changed credits and moved images. Source description and sort name are not copied. Page through changes before confirming.",
    input: { ...artistPair, offset: z.int().nonnegative().optional(), limit: pageLimit },
  }),
  get_playlist: tool({
    access: "read",
    readOnly: true,
    description: "Read a playlist with its ordered track IDs.",
    input: { playlistId: PlaylistIdSchema },
  }),
  get_playback: tool({
    access: "playback",
    readOnly: true,
    description:
      "List the account's connected devices, which one plays, and its queue, track and position.",
    input: {},
  }),
  control_playback: tool({
    access: "playback",
    readOnly: false,
    destructive: false,
    description:
      "Control the device that plays: play, pause, seek, skip, play tracks, change the queue, repeat or shuffle. setVolume goes to the device it names. When no device plays, play starts on deviceId, or else on the device that played last.",
    input: { command: PlaybackCommandSchema, deviceId: DeviceIdSchema.optional() },
  }),
  transfer_playback: tool({
    access: "playback",
    readOnly: false,
    destructive: false,
    description:
      "Move playback to another connected device, keeping the queue and position. play starts or pauses it there.",
    input: { deviceId: DeviceIdSchema, play: z.boolean().optional() },
  }),
  merge_artists: tool({
    access: "edit",
    readOnly: false,
    destructive: true,
    description:
      "Delete the source artist and transfer credits, aliases and images to the target. Confirm the preview with the user first. Preview again on conflict.",
    input: { ...artistPair, baseRevision: RevisionSchema, previewKey: z.string().length(43) },
  }),
  create_playlist: tool({
    access: "edit",
    readOnly: false,
    description: "Create a playlist, optionally with ordered track IDs.",
    input: {
      ...PlaylistCreateCommandSchema.omit({ type: true, playlistId: true }).shape,
      baseRevision: RevisionSchema,
    },
  }),
  update_playlist: tool({
    access: "edit",
    readOnly: false,
    description: "Edit the playlist title or description.",
    input: { ...commandFields(PlaylistUpdateCommandSchema.shape), baseRevision: RevisionSchema },
  }),
  add_playlist_tracks: tool({
    access: "edit",
    readOnly: false,
    description:
      "Append tracks to a playlist. A track may appear more than once; each addition is a new entry.",
    input: { ...commandFields(PlaylistTracksAddCommandSchema.shape), baseRevision: RevisionSchema },
  }),
  remove_playlist_entries: tool({
    access: "edit",
    readOnly: false,
    description: "Remove entries (by playlist entry ID) from a playlist without deleting music.",
    input: {
      ...commandFields(PlaylistEntriesRemoveCommandSchema.shape),
      baseRevision: RevisionSchema,
    },
  }),
  reorder_playlist_entry: tool({
    access: "edit",
    readOnly: false,
    description: "Move one entry within a playlist, before or after another entry.",
    input: {
      ...commandFields(PlaylistEntriesReorderCommandSchema.shape),
      baseRevision: RevisionSchema,
    },
  }),
  prepare_image_upload: tool({
    access: "uploads",
    readOnly: false,
    description:
      "Stage a new image without replacing current artwork. PUT the raw file to the temporary uploadUrl without Authorization, then call finish_image_upload. Keep the URL private. Use a distinct name to find the result.",
    input: {
      owner: ImageOwnerSchema,
      name: z.string().trim().min(1).max(512),
      filename: z.string().trim().min(1).max(1024),
      mediaType: z.enum(imageMediaTypes),
      byteSize: z
        .int()
        .positive()
        .max(64 * 1024 * 1024 - 1),
      sha256: Sha256Schema,
    },
  }),
  finish_image_upload: tool({
    access: "uploads",
    readOnly: false,
    description:
      "After PUT, verify the image and queue cloud conversion. Poll get_job, then list_images and set_image_role.",
    input: { sourceId: SourceIdSchema, sourceFileId: SourceFileIdSchema, sha256: Sha256Schema },
  }),
  set_image_role: tool({
    access: "edit",
    readOnly: false,
    description:
      "Assign an existing image of this owner as artwork or artist heroBackground. Use null to clear the role. Previous images are retained.",
    input: {
      baseRevision: RevisionSchema,
      ...ImageRoleReplaceCommandSchema.omit({ type: true }).shape,
    },
  }),
  create_artist: tool({
    access: "edit",
    readOnly: false,
    description: "Create a new artist with optional aliases.",
    input: ArtistCreateCommandSchema.omit({ type: true, artistId: true }).extend({
      baseRevision: RevisionSchema,
    }).shape,
  }),
  create_album: tool({
    access: "edit",
    readOnly: false,
    description: "Create a separate edition. Include at least one primary credit.",
    input: AlbumCreateCommandSchema.omit({ type: true, albumId: true }).extend({
      baseRevision: RevisionSchema,
    }).shape,
  }),
  update_album: tool({
    access: "edit",
    readOnly: false,
    description:
      "Edit a release, including ordered credits, release date, discs and tagIds. tagIds replaces the album's tags, which its tracks inherit.",
    input: {
      albumId: AlbumIdSchema,
      baseRevision: RevisionSchema,
      patch: AlbumUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  update_artist: tool({
    access: "edit",
    readOnly: false,
    description: "Edit an artist and their aliases.",
    input: {
      artistId: ArtistIdSchema,
      baseRevision: RevisionSchema,
      patch: ArtistUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  update_track: tool({
    access: "edit",
    readOnly: false,
    destructive: true,
    description:
      "Patch one track. tagIds replaces the track's own tags; album tags still apply. On conflict, read again and review the changes before retrying.",
    input: {
      trackId: TrackIdSchema,
      baseRevision: RevisionSchema,
      patch: TrackUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  create_tag: tool({
    access: "edit",
    readOnly: false,
    description: "Create a tag. Names are unique regardless of case and width.",
    input: { name: TagCreateCommandSchema.shape.name, baseRevision: RevisionSchema },
  }),
  rename_tag: tool({
    access: "edit",
    readOnly: false,
    description: "Rename a tag. Albums, tracks and profile rules keep it.",
    input: {
      tagId: TagIdSchema,
      baseRevision: RevisionSchema,
      name: TagUpdateCommandSchema.shape.patch.shape.name,
    },
  }),
  delete_tag: tool({
    access: "edit",
    readOnly: false,
    destructive: true,
    description:
      "Delete a tag and remove it from every album and track. Confirm with the user first.",
    input: { tagId: TagIdSchema, baseRevision: RevisionSchema },
  }),
} as const;

export type AgentToolName = keyof typeof AGENT_TOOLS;

/** The parsed input of a tool. */
export type AgentToolInput<Name extends AgentToolName> = z.output<
  z.ZodObject<(typeof AGENT_TOOLS)[Name]["input"]>
>;

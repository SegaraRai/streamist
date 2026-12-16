import { z } from "zod";

import { ImageOwnerSchema } from "./entities.ts";
import {
  AlbumCreateCommandSchema,
  AlbumUpdateCommandSchema,
  ArtistCreateCommandSchema,
  ArtistUpdateCommandSchema,
  GrantNameSchema,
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
import type { Scope } from "./scopes.ts";
import { imageMediaTypes } from "./upload-formats.ts";

export interface AgentTool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  /**
   * Every scope that the API routes the tool calls require. A caller is offered the tool only
   * when it holds them all, so any set of granted scopes leaves a working set of tools.
   */
  scopes: readonly Scope[];
  /** Reads only; changes only by adding (or by steering playback); or may overwrite and remove. */
  effect: "read" | "additive" | "destructive";
  /** The person confirms it before it runs: an agent asks them, a page shows its own dialog. */
  confirm?: true;
  /** Needs the agent to send a file over HTTP itself, which an agent in a page cannot do. */
  remoteOnly?: true;
  description: string;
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
    scopes: ["library:read"],
    effect: "read",
    description: "Recent library jobs, newest first. Follow nextCursor for older imports.",
    input: {
      cursor: z.string().optional(),
      limit: pageLimit,
    },
  }),
  get_job: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Get processing status, files and current track IDs for a job. Track revisions are not library revisions.",
    input: {
      jobId: JobIdSchema,
    },
  }),
  remove_job: tool({
    scopes: ["library:write"],
    effect: "destructive",
    description:
      "Remove a job from the import history that is finished, or that waits for local transcoding (executor local). What it imported stays; the files it did not import are deleted.",
    input: {
      jobId: JobIdSchema,
    },
  }),
  transcode_job_in_cloud: tool({
    scopes: ["library:write"],
    effect: "additive",
    description:
      "Let the server transcode what remains of a job that waits for local transcoding (executor local), for example when the computer that imported it is gone.",
    input: {
      jobId: JobIdSchema,
    },
  }),
  search_library: tool({
    scopes: ["library:read"],
    effect: "read",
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
    scopes: ["library:read"],
    effect: "read",
    description:
      "List tags with how many albums and tracks carry each directly. Tracks also inherit their album's tags.",
    input: {},
  }),
  get_tracks: tool({
    scopes: ["library:read"],
    effect: "read",
    description: "Read tracks in requested order. Use revision as baseRevision for edits.",
    input: { trackIds: z.array(TrackIdSchema).min(1).max(100) },
  }),
  get_track_details: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Read a track's comment, lyrics and original file tags, which get_tracks leaves out.",
    input: { trackId: TrackIdSchema },
  }),
  get_collection: tool({
    scopes: ["library:read"],
    effect: "read",
    description: "Read an album or artist with its credits, aliases and matching track IDs.",
    input: {
      id: z.union([ArtistIdSchema, AlbumIdSchema]),
      kind: z.enum(["artist", "album"]),
    },
  }),
  list_images: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "List images and their assigned roles for one album, artist or playlist. Use revision for set_image_role.",
    input: { owner: ImageOwnerSchema },
  }),
  get_media_links: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Create temporary download URLs (about 15 minutes) for tracks, images, or every track of an album, artist or playlist. GET each URL without Authorization; it downloads as an attachment. quality original is the uploaded file, encoded is the transcoded download. Keep URLs private.",
    input: {
      ids: z.array(z.string().min(1).max(128)).min(1).max(100),
      quality: z.enum(["original", "encoded"]).optional(),
      includeArtwork: z.boolean().optional(),
    },
  }),
  preview_artist_merge: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Dry run only. Review the artist that would be deleted, resulting aliases, changed credits and moved images. Source description and sort name are not copied. Page through changes before confirming.",
    input: {
      ...artistPair,
      offset: z.int().nonnegative().optional(),
      limit: pageLimit,
    },
  }),
  get_playlist: tool({
    scopes: ["library:read"],
    effect: "read",
    description: "Read a playlist with its ordered track IDs.",
    input: { playlistId: PlaylistIdSchema },
  }),
  get_playback: tool({
    scopes: ["playback"],
    effect: "read",
    description:
      "List the account's connected devices, which one plays, and its queue, track and position.",
    input: {},
  }),
  control_playback: tool({
    scopes: ["playback"],
    effect: "additive",
    description:
      "Control the device that plays: play, pause, seek, skip, play tracks, change the queue, repeat or shuffle. setVolume goes to the device it names. When no device plays, play starts on deviceId, or else on the device that played last.",
    input: {
      command: PlaybackCommandSchema,
      deviceId: DeviceIdSchema.optional(),
    },
  }),
  transfer_playback: tool({
    scopes: ["playback"],
    effect: "additive",
    description:
      "Move playback to another connected device, keeping the queue and position. play starts or pauses it there.",
    input: {
      deviceId: DeviceIdSchema,
      play: z.boolean().optional(),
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
      baseRevision: RevisionSchema,
      previewKey: z.string().length(43),
    },
  }),
  create_playlist: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a playlist, optionally with ordered track IDs.",
    input: {
      ...PlaylistCreateCommandSchema.omit({ type: true, playlistId: true }).shape,
      baseRevision: RevisionSchema,
    },
  }),
  update_playlist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Edit the playlist title or description.",
    input: {
      ...commandFields(PlaylistUpdateCommandSchema.shape),
      baseRevision: RevisionSchema,
    },
  }),
  add_playlist_tracks: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Append tracks to a playlist. A track may appear more than once; each addition is a new entry.",
    input: {
      ...commandFields(PlaylistTracksAddCommandSchema.shape),
      baseRevision: RevisionSchema,
    },
  }),
  remove_playlist_entries: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Remove entries (by playlist entry ID) from a playlist without deleting music.",
    input: {
      ...commandFields(PlaylistEntriesRemoveCommandSchema.shape),
      baseRevision: RevisionSchema,
    },
  }),
  reorder_playlist_entry: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Move one entry within a playlist, before or after another entry.",
    input: {
      ...commandFields(PlaylistEntriesReorderCommandSchema.shape),
      baseRevision: RevisionSchema,
    },
  }),
  prepare_image_upload: tool({
    scopes: ["library:read", "uploads"],
    effect: "additive",
    remoteOnly: true,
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
      /** Optional: the server measures the file itself, and checks it against this when given. */
      sha256: Sha256Schema.optional(),
    },
  }),
  finish_image_upload: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "After PUT, verify the image and queue cloud conversion. Poll get_job, then list_images and set_image_role.",
    input: {
      sourceId: SourceIdSchema,
      sourceFileId: SourceFileIdSchema,
      sha256: Sha256Schema.optional(),
    },
  }),
  set_image_role: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Assign an existing image of this owner as artwork or artist heroBackground. Use null to clear the role. Previous images are retained.",
    input: {
      baseRevision: RevisionSchema,
      ...ImageRoleReplaceCommandSchema.omit({ type: true }).shape,
    },
  }),
  create_artist: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a new artist with optional aliases.",
    input: ArtistCreateCommandSchema.omit({ type: true, artistId: true }).extend({
      baseRevision: RevisionSchema,
    }).shape,
  }),
  create_album: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a separate edition. Include at least one primary credit.",
    input: AlbumCreateCommandSchema.omit({ type: true, albumId: true }).extend({
      baseRevision: RevisionSchema,
    }).shape,
  }),
  update_album: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Edit a release, including ordered credits, release date, discs and tagIds. tagIds replaces the album's tags, which its tracks inherit.",
    input: {
      albumId: AlbumIdSchema,
      baseRevision: RevisionSchema,
      patch: AlbumUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  update_artist: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Edit an artist and their aliases.",
    input: {
      artistId: ArtistIdSchema,
      baseRevision: RevisionSchema,
      patch: ArtistUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  update_track: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Patch one track. tagIds replaces the track's own tags; album tags still apply. On conflict, read again and review the changes before retrying.",
    input: {
      trackId: TrackIdSchema,
      baseRevision: RevisionSchema,
      patch: TrackUpdateCommandSchema.shape.patch.strict(),
    },
  }),
  create_tag: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description: "Create a tag. Names are unique regardless of case and width.",
    input: { name: TagCreateCommandSchema.shape.name, baseRevision: RevisionSchema },
  }),
  rename_tag: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Rename a tag. Albums, tracks and profile rules keep it.",
    input: {
      tagId: TagIdSchema,
      baseRevision: RevisionSchema,
      name: TagUpdateCommandSchema.shape.patch.shape.name,
    },
  }),
  delete_tag: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Delete a tag and remove it from every album and track. Confirm with the user first.",
    input: {
      tagId: TagIdSchema,
      baseRevision: RevisionSchema,
    },
  }),
  list_signins: tool({
    scopes: ["signins:read"],
    effect: "read",
    description:
      "List where the account is signed in: browser sessions, connected apps (the CLI, MCP clients like this one, the native apps) and the names of passkeys. current marks the caller's own.",
    input: {},
  }),
  rename_app: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    description:
      "Name a connected app so the account holder can tell it apart. A null name shows the app's own name.",
    input: {
      appId: z.string().min(1),
      name: GrantNameSchema.nullable(),
    },
  }),
  disconnect_app: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Disconnect a connected app at once; it must be connected again to return. Disconnecting the caller's own ends this connection. Confirm with the user first.",
    input: {
      appId: z.string().min(1),
    },
  }),
  sign_out_browser: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Sign out a browser session at once; whoever uses it must sign in again with a passkey. Confirm with the user first.",
    input: {
      sessionId: z.string().min(1),
    },
  }),
  list_members: tool({
    scopes: ["members:read"],
    effect: "read",
    description:
      "List the members of this Streamist instance and its open invitation links. Only the instance owner may.",
    input: {},
  }),
  create_invitation: tool({
    scopes: ["members:read", "members:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Make a link that registers one new member of this Streamist instance. It works once and expires in 7 days. A null username lets the invitee choose; a link for a username replaces the earlier one. The URL is shown only in this answer: give it to the user and to no one else. Only the instance owner may. Confirm with the user first.",
    input: {
      username: z.string().trim().min(1).max(64).nullable(),
    },
  }),
  revoke_invitation: tool({
    scopes: ["members:read", "members:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Revoke an open invitation link at once; whoever has it can no longer register. Only the instance owner may. Confirm with the user first.",
    input: {
      invitationId: z.string().min(1),
    },
  }),
} as const;

export type AgentToolName = keyof typeof AGENT_TOOLS;

/** The parsed input of a tool. */
export type AgentToolInput<Name extends AgentToolName> = z.output<
  z.ZodObject<(typeof AGENT_TOOLS)[Name]["input"]>
>;

/** The tools a caller holding `scopes` can use, in the order agents see them. */
export function agentToolsFor(scopes: ReadonlySet<string>): AgentToolName[] {
  return (Object.keys(AGENT_TOOLS) as AgentToolName[]).filter((name) =>
    (AGENT_TOOLS[name] as AgentTool).scopes.every((scope) => scopes.has(scope)),
  );
}

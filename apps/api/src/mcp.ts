import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  AlbumCreateCommandSchema,
  AlbumIdSchema,
  AlbumUpdateCommandSchema,
  ArtistCreateCommandSchema,
  ArtistIdSchema,
  ArtistMergePreviewSchema,
  ArtistUpdateCommandSchema,
  collectionTrackIds,
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateMediaLinksResponseSchema,
  CreateUploadApiResponseSchema,
  CreateUploadRequestSchema,
  DeviceIdSchema,
  GetJobResponseSchema,
  imageMediaTypes,
  ImageOwnerSchema,
  ImageRoleReplaceCommandSchema,
  JobIdSchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  LibrarySnapshotResponseSchema,
  ListJobsResponseSchema,
  planMediaDownloads,
  PlaybackCommandSchema,
  PlaybackDeviceSchema,
  playbackPositionMs,
  PlaybackSessionSchema,
  PlaylistCreateCommandSchema,
  PlaylistEntriesRemoveCommandSchema,
  PlaylistEntriesReorderCommandSchema,
  PlaylistIdSchema,
  PlaylistTracksAddCommandSchema,
  PlaylistUpdateCommandSchema,
  RevisionSchema,
  searchLibrary,
  Sha256Schema,
  SourceFileIdSchema,
  SourceIdSchema,
  TagCreateCommandSchema,
  TagIdSchema,
  TagUpdateCommandSchema,
  TrackDetailsResponseSchema,
  TrackIdSchema,
  TrackUpdateCommandSchema,
  UserIdSchema,
} from "@streamist/core";
import { Hono } from "hono";
import { z } from "zod";

import { tokenPrincipal, type AppEnv } from "./auth/principal.ts";
import { SCOPES } from "./auth/scopes.ts";
import { applicationOrigins } from "./auth/security.ts";
import type { Env } from "./env.ts";
import {
  clientAddress,
  limitDaily,
  limitPrincipal,
  markInternalRequest,
  rateLimitedResponse,
  withinRateLimit,
} from "./ops/rate-limit.ts";
import { sha256 as digest, jsonError, uuidV7 } from "./utils.ts";

type Options = {
  origin: string;
  token: string;
  /** The scopes of the caller's token; tools that need others are not offered. */
  scopes?: ReadonlySet<string>;
  transport?: (url: URL, init: RequestInit) => Promise<Response>;
};

export function createServer({ origin, token, scopes = new Set(), transport = fetch }: Options) {
  const edit = scopes.has("library:write");
  const playback = scopes.has("playback");
  const uploads = edit && scopes.has("uploads");
  if (!URL.canParse(origin) || !/^[A-Za-z0-9_-]{43}$/u.test(token)) {
    throw new Error("Check STREAMIST_ORIGIN and STREAMIST_ACCESS_TOKEN");
  }

  const url = new URL(origin);
  if (
    url.username ||
    url.password ||
    url.href !== url.origin + "/" ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw new Error("Expected an HTTPS origin or local HTTP origin");
  }

  const server = new McpServer({ name: "streamist", version: "0.0.0" });

  async function request(path: string, body?: unknown) {
    const response = await transport(new URL(path, url), {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      throw new Error("Streamist HTTP " + response.status);
    }
    return response.json();
  }

  function data<T>(result: { ok: true; data: T } | { ok: false }): T {
    if (!result.ok) {
      throw new Error("Streamist rejected the request");
    }
    return result.data;
  }

  function output(value: unknown, isError = false) {
    return {
      content: [{ type: "text" as const, text: JSON.stringify(value) }],
      isError,
    };
  }

  const read = { readOnlyHint: true, openWorldHint: false };

  const pageLimit = z.int().min(1).max(100).optional();

  server.registerTool(
    "list_jobs",
    {
      description: "Recent library jobs, newest first. Follow nextCursor for older imports.",
      annotations: read,
      inputSchema: { cursor: z.string().optional(), limit: pageLimit },
    },
    async ({ cursor, limit }) => {
      const params = new URLSearchParams({ limit: String(limit ?? 30) });
      if (cursor) {
        params.set("cursor", cursor);
      }
      return output(
        data(ListJobsResponseSchema.parse(await request("/api/library/jobs?" + params))),
      );
    },
  );

  server.registerTool(
    "get_job",
    {
      description:
        "Get processing status, files and current track IDs for a job. Track revisions are not library revisions.",
      annotations: read,
      inputSchema: { jobId: JobIdSchema },
    },
    async ({ jobId }) =>
      output(data(GetJobResponseSchema.parse(await request("/api/library/jobs/" + jobId)))),
  );

  const snapshot = async () =>
    data(LibrarySnapshotResponseSchema.parse(await request("/api/library/snapshot")));

  server.registerTool(
    "search_library",
    {
      description:
        'Search titles and names. Narrow by tags with tag:name, tag:"two words" or -tag:name. Returns compact results and a library revision for edits.',
      annotations: read,
      inputSchema: {
        query: z.string().trim().min(1),
        kind: z.enum(["artist", "album", "playlist", "track"]).optional(),
        offset: z.int().nonnegative().optional(),
        limit: pageLimit,
      },
    },
    async ({ query, kind, offset = 0, limit = 30 }) => {
      const { entities, revision } = await snapshot();
      const results = searchLibrary(entities, query, kind);
      return output({
        revision,
        total: results.length,
        results: results.slice(offset, offset + limit),
      });
    },
  );

  server.registerTool(
    "list_tags",
    {
      description:
        "List tags with how many albums and tracks carry each directly. Tracks also inherit their album's tags.",
      annotations: read,
      inputSchema: {},
    },
    async () => {
      const { entities, revision } = await snapshot();
      const counts = new Map<string, { albums: number; tracks: number }>();
      for (const entity of entities) {
        if (entity.entityType === "album" || entity.entityType === "track") {
          for (const tagId of entity.tagIds) {
            const count = counts.get(tagId) ?? { albums: 0, tracks: 0 };
            count[entity.entityType === "album" ? "albums" : "tracks"] += 1;
            counts.set(tagId, count);
          }
        }
      }
      return output({
        revision,
        tags: entities.flatMap((entity) =>
          entity.entityType === "tag"
            ? [
                {
                  id: entity.id,
                  name: entity.name,
                  ...(counts.get(entity.id) ?? { albums: 0, tracks: 0 }),
                },
              ]
            : [],
        ),
      });
    },
  );

  server.registerTool(
    "get_tracks",
    {
      description: "Read tracks in requested order. Use revision as baseRevision for edits.",
      annotations: read,
      inputSchema: { trackIds: z.array(TrackIdSchema).min(1).max(100) },
    },
    async ({ trackIds }) => {
      const { entities, revision } = await snapshot();
      const tracks = new Map(
        entities.filter((e) => e.entityType === "track").map((t) => [t.id, t]),
      );
      return output({
        revision,
        tracks: trackIds.map((id) => tracks.get(id) ?? { id, missing: true }),
      });
    },
  );

  server.registerTool(
    "get_track_details",
    {
      description:
        "Read a track's comment, lyrics and original file tags, which get_tracks leaves out.",
      annotations: read,
      inputSchema: { trackId: TrackIdSchema },
    },
    async ({ trackId }) =>
      output(
        data(
          TrackDetailsResponseSchema.parse(await request(`/api/library/tracks/${trackId}/details`)),
        ),
      ),
  );

  server.registerTool(
    "get_collection",
    {
      description: "Read an album or artist with its credits, aliases and matching track IDs.",
      annotations: read,
      inputSchema: {
        id: z.union([ArtistIdSchema, AlbumIdSchema]),
        kind: z.enum(["artist", "album"]),
      },
    },
    async ({ id, kind }) => {
      const { entities, revision } = await snapshot();
      const collection = entities.find((e) => e.entityType === kind && e.id === id);
      if (!collection) {
        return output({ missing: true, revision }, true);
      }
      const trackIds = collectionTrackIds(entities, kind, id);
      return output({ collection, trackIds, revision });
    },
  );

  server.registerTool(
    "list_images",
    {
      description:
        "List images and their assigned roles for one album, artist or playlist. Use revision for set_image_role.",
      annotations: read,
      inputSchema: { owner: ImageOwnerSchema },
    },
    async ({ owner }) => {
      const { entities, revision } = await snapshot();
      const images = entities.flatMap((e) =>
        e.entityType === "image" && e.owner.type === owner.type && e.owner.id === owner.id
          ? [
              {
                id: e.id,
                name: e.name,
                role: e.role,
                width: e.width,
                height: e.height,
                hasOriginal: e.downloadPath !== null,
              },
            ]
          : [],
      );
      return output({ revision, images });
    },
  );

  server.registerTool(
    "get_media_links",
    {
      description:
        "Create temporary download URLs (about 15 minutes) for tracks, images, or every track of an album, artist or playlist. GET each URL without Authorization; it downloads as an attachment. quality original is the uploaded file, encoded is the transcoded download. Keep URLs private.",
      annotations: read,
      inputSchema: {
        ids: z.array(z.string().min(1).max(128)).min(1).max(100),
        quality: z.enum(["original", "encoded"]).optional(),
        includeArtwork: z.boolean().optional(),
      },
    },
    async ({ ids, quality = "original", includeArtwork = false }) => {
      const { entities } = await snapshot();
      const plan = planMediaDownloads(entities, { ids, quality, includeArtwork });
      if (plan.items.length === 0) {
        return output({ links: [], missing: plan.missing }, true);
      }
      const links = [];
      for (let start = 0; start < plan.items.length; start += 100) {
        const batch = plan.items.slice(start, start + 100);
        const result = data(
          CreateMediaLinksResponseSchema.parse(
            await request("/api/media/links", { paths: batch.map((item) => item.path) }),
          ),
        );
        links.push(
          ...result.links.map((link, index) => ({
            entityType: batch[index]?.entityType,
            entityId: batch[index]?.entityId,
            filename: link.filename,
            mediaType: link.mediaType,
            byteSize: link.byteSize,
            url: link.url,
            expiresAt: link.expiresAt,
          })),
        );
      }
      return output({ links, missing: plan.missing });
    },
  );

  const artistPair = { sourceArtistId: ArtistIdSchema, targetArtistId: ArtistIdSchema };
  const mergeKey = (source: string, target: string, revision: number) =>
    digest(JSON.stringify(["artist.merge", source, target, revision, token]));

  server.registerTool(
    "preview_artist_merge",
    {
      description:
        "Dry run only. Review the artist that would be deleted, resulting aliases, changed credits and moved images. Source description and sort name are not copied. Page through changes before confirming.",
      annotations: read,
      inputSchema: { ...artistPair, offset: z.int().nonnegative().optional(), limit: pageLimit },
    },
    async ({ sourceArtistId, targetArtistId, offset = 0, limit = 25 }) => {
      const params = new URLSearchParams({ sourceArtistId, targetArtistId });
      const impact = ArtistMergePreviewSchema.parse(
        await request("/api/manage/library/artist-merge-preview?" + params),
      );
      if (
        impact.removedArtist.id !== sourceArtistId ||
        impact.retainedArtist.id !== targetArtistId
      ) {
        return output({ outcome: "invalid_preview" }, true);
      }
      const { revision, removedArtist, retainedArtist, albums, tracks, images } = impact;
      const changes = [
        ...albums.map((album) => ({ album })),
        ...tracks.map((track) => ({ track })),
        ...images.map((image) => ({ image })),
      ];
      return output({
        revision,
        removedArtist,
        retainedArtist,
        counts: { albums: albums.length, tracks: tracks.length, images: images.length },
        changes: changes.slice(offset, offset + limit),
        nextOffset: offset + limit < changes.length ? offset + limit : null,
        ...(edit ? { previewKey: await mergeKey(sourceArtistId, targetArtistId, revision) } : {}),
      });
    },
  );

  server.registerTool(
    "get_playlist",
    {
      description: "Read a playlist with its ordered track IDs.",
      annotations: read,
      inputSchema: { playlistId: PlaylistIdSchema },
    },
    async ({ playlistId }) => {
      const { revision, entities } = await snapshot();
      const playlist = entities.find((e) => e.entityType === "playlist" && e.id === playlistId);
      return playlist ? output({ revision, playlist }) : output({ revision, missing: true }, true);
    },
  );

  if (playback) {
    const PlaybackOverviewSchema = z.object({
      ok: z.literal(true),
      data: z.object({
        serverTime: z.int(),
        devices: z.array(PlaybackDeviceSchema),
        session: PlaybackSessionSchema,
      }),
    });

    // A position is anchored to the hub's clock; an agent reads it as of the response.
    const overview = (body: unknown) => {
      const { serverTime, devices, session } = PlaybackOverviewSchema.parse(body).data;
      const state = session.state && {
        ...session.state,
        positionMs: playbackPositionMs(session.state, serverTime),
      };
      return {
        devices,
        activeDeviceId: session.activeDeviceId,
        lastActiveDeviceId: session.lastActiveDeviceId,
        state: state && {
          currentTrackId: state.currentTrackId,
          queueIds: state.queueIds,
          playing: state.playing,
          positionMs: state.positionMs,
          repeat: state.repeat,
          shuffled: state.shuffled,
        },
      };
    };

    async function control(body: unknown) {
      const response = await transport(new URL("/api/playback/control", url), {
        method: "POST",
        redirect: "error",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result: unknown = await response.json().catch(() => null);
      if (response.status === 409) {
        return output(result, true);
      }
      if (!response.ok) {
        throw new Error("Streamist HTTP " + response.status);
      }
      return output(overview(result));
    }

    server.registerTool(
      "get_playback",
      {
        description:
          "List the account's connected devices, which one plays, and its queue, track and position.",
        annotations: read,
        inputSchema: {},
      },
      async () => output(overview(await request("/api/playback"))),
    );

    server.registerTool(
      "control_playback",
      {
        description:
          "Control the device that plays: play, pause, seek, skip, play tracks, change the queue, repeat or shuffle. setVolume goes to the device it names. When no device plays, play starts on deviceId, or else on the device that played last.",
        annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: false },
        inputSchema: { command: PlaybackCommandSchema, deviceId: DeviceIdSchema.optional() },
      },
      async ({ command, deviceId }) =>
        control({ type: "command", command, ...(deviceId ? { deviceId } : {}) }),
    );

    server.registerTool(
      "transfer_playback",
      {
        description:
          "Move playback to another connected device, keeping the queue and position. play starts or pauses it there.",
        annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: false },
        inputSchema: { deviceId: DeviceIdSchema, play: z.boolean().optional() },
      },
      async ({ deviceId, play }) =>
        control({ type: "transfer", deviceId, ...(play === undefined ? {} : { play }) }),
    );
  }

  if (edit) {
    async function apply(baseRevision: number, command: unknown, createdId?: string) {
      const session = z
        .object({
          ok: z.literal(true),
          data: z.object({
            user: z.object({ id: UserIdSchema }),
            revision: RevisionSchema,
          }),
        })
        .parse(await request("/api/session")).data;
      if (session.revision !== baseRevision) {
        return output({ outcome: "conflict", revision: session.revision }, true);
      }
      const envelope = LibraryCommandEnvelopeSchema.parse({
        commandId: uuidV7(),
        userId: session.user.id,
        baseRevision,
        createdAt: new Date().toISOString(),
        command,
      });
      const receipt = z
        .object({ ok: z.literal(true), data: LibraryCommandReceiptSchema })
        .parse(await request("/api/manage/library/commands", envelope)).data;
      return output(
        createdId && receipt.outcome === "applied" ? { ...receipt, createdId } : receipt,
        receipt.outcome === "conflict" || receipt.outcome === "rejected",
      );
    }

    server.registerTool(
      "merge_artists",
      {
        description:
          "Delete the source artist and transfer credits, aliases and images to the target. Confirm the preview with the user first. Preview again on conflict.",
        annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
        inputSchema: {
          ...artistPair,
          baseRevision: RevisionSchema,
          previewKey: z.string().length(43),
        },
      },
      async ({ sourceArtistId, targetArtistId, baseRevision, previewKey }) => {
        if (previewKey !== (await mergeKey(sourceArtistId, targetArtistId, baseRevision))) {
          return output({ outcome: "preview_required" }, true);
        }
        return apply(baseRevision, { type: "artist.merge", sourceArtistId, targetArtistId });
      },
    );

    server.registerTool(
      "create_playlist",
      {
        description: "Create a playlist, optionally with ordered track IDs.",
        inputSchema: {
          ...PlaylistCreateCommandSchema.omit({ type: true, playlistId: true }).shape,
          baseRevision: RevisionSchema,
        },
      },
      async ({ baseRevision, ...fields }) => {
        const playlistId = uuidV7();
        return apply(baseRevision, { ...fields, type: "playlist.create", playlistId }, playlistId);
      },
    );

    for (const [name, description, schema] of [
      ["update_playlist", "Edit the playlist title or description.", PlaylistUpdateCommandSchema],
      [
        "add_playlist_tracks",
        "Append tracks to a playlist. A track may appear more than once; each addition is a new entry.",
        PlaylistTracksAddCommandSchema,
      ],
      [
        "remove_playlist_entries",
        "Remove entries (by playlist entry ID) from a playlist without deleting music.",
        PlaylistEntriesRemoveCommandSchema,
      ],
      [
        "reorder_playlist_entry",
        "Move one entry within a playlist, before or after another entry.",
        PlaylistEntriesReorderCommandSchema,
      ],
    ] as const) {
      const { type, ...fields } = schema.shape;
      server.registerTool(
        name,
        { description, inputSchema: { ...fields, baseRevision: RevisionSchema } },
        async ({ baseRevision, ...args }: { baseRevision: number }) =>
          apply(baseRevision, { ...args, type: type.value }),
      );
    }

    if (uploads) {
      server.registerTool(
        "prepare_image_upload",
        {
          description:
            "Stage a new image without replacing current artwork. PUT the raw file to the temporary uploadUrl without Authorization, then call finish_image_upload. Keep the URL private. Use a distinct name to find the result.",
          inputSchema: {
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
        },
        async ({ owner, name, ...file }) => {
          const { entities, revision } = await snapshot();
          if (!entities.some((e) => e.entityType === owner.type && e.id === owner.id)) {
            return output({ missing: true, revision }, true);
          }
          const body = CreateUploadRequestSchema.parse({
            ...file,
            kind: "image",
            imageOwner: owner,
            imageName: name,
            imageRole: null,
          });
          return output(
            data(CreateUploadApiResponseSchema.parse(await request("/api/uploads", body))),
          );
        },
      );

      server.registerTool(
        "finish_image_upload",
        {
          description:
            "After PUT, verify the image and queue cloud conversion. Poll get_job, then list_images and set_image_role.",
          inputSchema: {
            sourceId: SourceIdSchema,
            sourceFileId: SourceFileIdSchema,
            sha256: Sha256Schema,
          },
        },
        async ({ sourceId, sourceFileId, sha256 }) => {
          const path = "/api/uploads/" + sourceId;
          const result = data(
            CompleteUploadResponseSchema.parse(
              await request(path + "/" + sourceFileId + "/complete", {
                sourceFileId,
                sha256,
                parts: [],
              }),
            ),
          );
          if (result.outcome === "queued") {
            return output({ job: result.job });
          }
          return output(
            data(
              CommitUploadSourceResponseSchema.parse(
                await request(path + "/commit", {
                  sourceFileIds: [sourceFileId],
                  transcode: "cloud",
                }),
              ),
            ),
          );
        },
      );
    }

    server.registerTool(
      "set_image_role",
      {
        description:
          "Assign an existing image of this owner as artwork or artist heroBackground. Use null to clear the role. Previous images are retained.",
        inputSchema: {
          baseRevision: RevisionSchema,
          ...ImageRoleReplaceCommandSchema.omit({ type: true }).shape,
        },
      },
      async ({ baseRevision, ...args }) =>
        apply(baseRevision, { type: "image.role.replace", ...args }),
    );

    server.registerTool(
      "create_artist",
      {
        description: "Create a new artist with optional aliases.",
        inputSchema: ArtistCreateCommandSchema.omit({ type: true, artistId: true }).extend({
          baseRevision: RevisionSchema,
        }).shape,
      },
      async ({ baseRevision, ...fields }) => {
        const artistId = uuidV7();
        return apply(baseRevision, { ...fields, type: "artist.create", artistId }, artistId);
      },
    );

    server.registerTool(
      "create_album",
      {
        description: "Create a separate edition. Include at least one primary credit.",
        inputSchema: AlbumCreateCommandSchema.omit({ type: true, albumId: true }).extend({
          baseRevision: RevisionSchema,
        }).shape,
      },
      async ({ baseRevision, ...fields }) => {
        const albumId = uuidV7();
        return apply(baseRevision, { ...fields, type: "album.create", albumId }, albumId);
      },
    );

    server.registerTool(
      "update_album",
      {
        description:
          "Edit a release, including ordered credits, release date, discs and tagIds. tagIds replaces the album's tags, which its tracks inherit.",
        inputSchema: {
          albumId: AlbumIdSchema,
          baseRevision: RevisionSchema,
          patch: AlbumUpdateCommandSchema.shape.patch.strict(),
        },
      },
      async ({ baseRevision, ...fields }) =>
        apply(baseRevision, { ...fields, type: "album.update" }),
    );

    server.registerTool(
      "update_artist",
      {
        description: "Edit an artist and their aliases.",
        inputSchema: {
          artistId: ArtistIdSchema,
          baseRevision: RevisionSchema,
          patch: ArtistUpdateCommandSchema.shape.patch.strict(),
        },
      },
      async ({ baseRevision, ...fields }) =>
        apply(baseRevision, { ...fields, type: "artist.update" }),
    );

    server.registerTool(
      "update_track",
      {
        description:
          "Patch one track. tagIds replaces the track's own tags; album tags still apply. On conflict, read again and review the changes before retrying.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: false,
        },
        inputSchema: {
          trackId: TrackIdSchema,
          baseRevision: RevisionSchema,
          patch: TrackUpdateCommandSchema.shape.patch.strict(),
        },
      },
      async ({ trackId, baseRevision, patch }) => {
        return apply(baseRevision, { type: "track.update", trackId, patch });
      },
    );

    server.registerTool(
      "create_tag",
      {
        description: "Create a tag. Names are unique regardless of case and width.",
        inputSchema: {
          name: TagCreateCommandSchema.shape.name,
          baseRevision: RevisionSchema,
        },
      },
      async ({ baseRevision, name }) => {
        const tagId = uuidV7();
        return apply(baseRevision, { type: "tag.create", tagId, name }, tagId);
      },
    );

    server.registerTool(
      "rename_tag",
      {
        description: "Rename a tag. Albums, tracks and profile rules keep it.",
        inputSchema: {
          tagId: TagIdSchema,
          baseRevision: RevisionSchema,
          name: TagUpdateCommandSchema.shape.patch.shape.name,
        },
      },
      async ({ tagId, baseRevision, name }) =>
        apply(baseRevision, { type: "tag.update", tagId, patch: { name } }),
    );

    server.registerTool(
      "delete_tag",
      {
        description:
          "Delete a tag and remove it from every album and track. Confirm with the user first.",
        annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
        inputSchema: { tagId: TagIdSchema, baseRevision: RevisionSchema },
      },
      async ({ tagId, baseRevision }) => apply(baseRevision, { type: "tag.delete", tagId }),
    );
  }
  return server;
}

export async function serveMcp(request: Request, options: Options) {
  const server = createServer(options);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

/**
 * The MCP endpoint and its protected-resource metadata. Tools call the HTTP API through
 * `dispatch` with the agent's own token, so they pass the same validation and scopes.
 */
export function mcpRoutes(dispatch: (request: Request, env: Env) => Promise<Response>) {
  const routes = new Hono<AppEnv>();

  routes.get("/.well-known/oauth-protected-resource/mcp", (context) =>
    context.json({
      resource: new URL("/mcp", context.env.APP_ORIGIN).href,
      authorization_servers: [context.env.APP_ORIGIN],
      scopes_supported: [...SCOPES, "offline_access"],
      bearer_methods_supported: ["header"],
    }),
  );

  routes.all("/mcp", async (context) => {
    const origin = context.env.APP_ORIGIN;
    const source = context.req.header("Origin");
    if (
      source !== undefined &&
      !applicationOrigins(origin, context.env.DEVELOPMENT_ORIGIN).includes(source)
    ) {
      return jsonError("Untrusted request origin", 403);
    }
    // Agents authenticate with a token only: a browser cookie must never drive tools.
    const principal = await tokenPrincipal(context.req.raw, context.env);
    if (!principal) {
      // Without a token the endpoint only explains how to get one; it is counted by address.
      if (
        !(await withinRateLimit(
          context.env,
          "RATE_LIMIT_PUBLIC",
          `mcp:${clientAddress(context.req.raw)}`,
        ))
      ) {
        return rateLimitedResponse();
      }
    } else {
      const limited = limitDaily(context, principal) ?? (await limitPrincipal(context, principal));
      if (limited) {
        return limited;
      }
    }
    if (!principal?.scopes.has("library:read")) {
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate":
            'Bearer resource_metadata="' +
            new URL("/.well-known/oauth-protected-resource/mcp", origin).href +
            '"',
          "Cache-Control": "no-store",
        },
      });
    }
    if (context.req.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }
    return serveMcp(context.req.raw, {
      origin,
      token: context.req.header("Authorization")!.slice(7),
      scopes: principal.scopes,
      // The tool's own API requests were counted here, as one MCP request.
      transport: (url, init) => dispatch(markInternalRequest(new Request(url, init)), context.env),
    });
  });

  return routes;
}

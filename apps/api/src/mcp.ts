import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  AGENT_TOOLS,
  ArtistMergePreviewSchema,
  collectionTrackIds,
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateMediaLinksResponseSchema,
  CreateUploadApiResponseSchema,
  CreateUploadRequestSchema,
  GetJobResponseSchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  LibrarySnapshotResponseSchema,
  ListJobsResponseSchema,
  planMediaDownloads,
  PlaybackDeviceSchema,
  playbackPositionMs,
  PlaybackSessionSchema,
  RevisionSchema,
  searchLibrary,
  TrackDetailsResponseSchema,
  UserIdSchema,
  type AgentTool,
  type AgentToolAccess,
  type AgentToolInput,
  type AgentToolName,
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

  const access = new Set<AgentToolAccess>(["read"]);
  if (scopes.has("playback")) {
    access.add("playback");
  }
  if (scopes.has("library:write")) {
    access.add("edit");
    if (scopes.has("uploads")) {
      access.add("uploads");
    }
  }

  const server = new McpServer({
    name: "streamist",
    version: "0.0.0",
  });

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

  type Output = ReturnType<typeof output>;

  function output(value: unknown, isError = false) {
    return {
      content: [{ type: "text" as const, text: JSON.stringify(value) }],
      isError,
    };
  }

  const snapshot = async () =>
    data(LibrarySnapshotResponseSchema.parse(await request("/api/library/snapshot")));

  const mergeKey = (source: string, target: string, revision: number) =>
    digest(JSON.stringify(["artist.merge", source, target, revision, token]));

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
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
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
      return output(
        {
          outcome: "conflict",
          revision: session.revision,
        },
        true,
      );
    }
    const envelope = LibraryCommandEnvelopeSchema.parse({
      commandId: uuidV7(),
      userId: session.user.id,
      baseRevision,
      createdAt: new Date().toISOString(),
      command,
    });
    const receipt = z
      .object({
        ok: z.literal(true),
        data: LibraryCommandReceiptSchema,
      })
      .parse(await request("/api/manage/library/commands", envelope)).data;
    return output(
      createdId && receipt.outcome === "applied" ? { ...receipt, createdId } : receipt,
      receipt.outcome === "conflict" || receipt.outcome === "rejected",
    );
  }

  const handlers: { [Name in AgentToolName]: (input: AgentToolInput<Name>) => Promise<Output> } = {
    async list_jobs({ cursor, limit }) {
      const params = new URLSearchParams({ limit: String(limit ?? 30) });
      if (cursor) {
        params.set("cursor", cursor);
      }
      return output(
        data(ListJobsResponseSchema.parse(await request("/api/library/jobs?" + params))),
      );
    },
    async get_job({ jobId }) {
      return output(data(GetJobResponseSchema.parse(await request("/api/library/jobs/" + jobId))));
    },

    async search_library({ query, kind, offset = 0, limit = 30 }) {
      const { entities, revision } = await snapshot();
      const results = searchLibrary(entities, query, kind);
      return output({
        revision,
        total: results.length,
        results: results.slice(offset, offset + limit),
      });
    },
    async list_tags() {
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
    async get_tracks({ trackIds }) {
      const { entities, revision } = await snapshot();
      const tracks = new Map(
        entities.filter((e) => e.entityType === "track").map((t) => [t.id, t]),
      );
      return output({
        revision,
        tracks: trackIds.map((id) => tracks.get(id) ?? { id, missing: true }),
      });
    },
    async get_track_details({ trackId }) {
      return output(
        data(
          TrackDetailsResponseSchema.parse(await request(`/api/library/tracks/${trackId}/details`)),
        ),
      );
    },
    async get_collection({ id, kind }) {
      const { entities, revision } = await snapshot();
      const collection = entities.find((e) => e.entityType === kind && e.id === id);
      if (!collection) {
        return output({ missing: true, revision }, true);
      }
      const trackIds = collectionTrackIds(entities, kind, id);
      return output({ collection, trackIds, revision });
    },
    async list_images({ owner }) {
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
    async get_media_links({ ids, quality = "original", includeArtwork = false }) {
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
    async preview_artist_merge({ sourceArtistId, targetArtistId, offset = 0, limit = 25 }) {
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
        ...(access.has("edit")
          ? { previewKey: await mergeKey(sourceArtistId, targetArtistId, revision) }
          : {}),
      });
    },
    async get_playlist({ playlistId }) {
      const { revision, entities } = await snapshot();
      const playlist = entities.find((e) => e.entityType === "playlist" && e.id === playlistId);
      return playlist ? output({ revision, playlist }) : output({ revision, missing: true }, true);
    },

    async get_playback() {
      return output(overview(await request("/api/playback")));
    },
    async control_playback({ command, deviceId }) {
      return control({ type: "command", command, ...(deviceId ? { deviceId } : {}) });
    },
    async transfer_playback({ deviceId, play }) {
      return control({ type: "transfer", deviceId, ...(play === undefined ? {} : { play }) });
    },

    async merge_artists({ sourceArtistId, targetArtistId, baseRevision, previewKey }) {
      if (previewKey !== (await mergeKey(sourceArtistId, targetArtistId, baseRevision))) {
        return output({ outcome: "preview_required" }, true);
      }
      return apply(baseRevision, { type: "artist.merge", sourceArtistId, targetArtistId });
    },
    async create_playlist({ baseRevision, ...fields }) {
      const playlistId = uuidV7();
      return apply(baseRevision, { ...fields, type: "playlist.create", playlistId }, playlistId);
    },
    async update_playlist({ baseRevision, ...fields }) {
      return apply(baseRevision, { ...fields, type: "playlist.update" });
    },
    async add_playlist_tracks({ baseRevision, ...fields }) {
      return apply(baseRevision, { ...fields, type: "playlist.tracks.add" });
    },
    async remove_playlist_entries({ baseRevision, ...fields }) {
      return apply(baseRevision, { ...fields, type: "playlist.entries.remove" });
    },
    async reorder_playlist_entry({ baseRevision, ...fields }) {
      return apply(baseRevision, { ...fields, type: "playlist.entries.reorder" });
    },

    async prepare_image_upload({ owner, name, ...file }) {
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
      return output(data(CreateUploadApiResponseSchema.parse(await request("/api/uploads", body))));
    },
    async finish_image_upload({ sourceId, sourceFileId, sha256 }) {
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

    async set_image_role({ baseRevision, ...fields }) {
      return apply(baseRevision, { type: "image.role.replace", ...fields });
    },
    async create_artist({ baseRevision, ...fields }) {
      const artistId = uuidV7();
      return apply(baseRevision, { ...fields, type: "artist.create", artistId }, artistId);
    },
    async create_album({ baseRevision, ...fields }) {
      const albumId = uuidV7();
      return apply(baseRevision, { ...fields, type: "album.create", albumId }, albumId);
    },
    async update_album({ baseRevision, ...fields }) {
      return apply(baseRevision, { ...fields, type: "album.update" });
    },
    async update_artist({ baseRevision, ...fields }) {
      return apply(baseRevision, { ...fields, type: "artist.update" });
    },
    async update_track({ trackId, baseRevision, patch }) {
      return apply(baseRevision, { type: "track.update", trackId, patch });
    },
    async create_tag({ baseRevision, name }) {
      const tagId = uuidV7();
      return apply(baseRevision, { type: "tag.create", tagId, name }, tagId);
    },
    async rename_tag({ tagId, baseRevision, name }) {
      return apply(baseRevision, { type: "tag.update", tagId, patch: { name } });
    },
    async delete_tag({ tagId, baseRevision }) {
      return apply(baseRevision, { type: "tag.delete", tagId });
    },
  };

  for (const name of Object.keys(AGENT_TOOLS) as AgentToolName[]) {
    const tool: AgentTool = AGENT_TOOLS[name];
    if (!access.has(tool.access)) {
      continue;
    }
    const annotations = tool.readOnly
      ? { readOnlyHint: true, openWorldHint: false }
      : tool.destructive === undefined
        ? undefined
        : { destructiveHint: tool.destructive, readOnlyHint: false, openWorldHint: false };
    const handler = handlers[name] as (input: unknown) => Promise<Output>;
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input,
        ...(annotations && { annotations }),
      },
      (input) => handler(input),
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

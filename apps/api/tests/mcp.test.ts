import { randomUUIDv7 } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vite-plus/test";

import packageJson from "../package.json" with { type: "json" };
import { serveMcp, createServer } from "../src/mcp.ts";

const id = randomUUIDv7();
const user = randomUUIDv7();

const options = {
  origin: "https://streamist.example",
  token: "x".repeat(43),
  credential: "grant:a",
  userId: user,
};
const date = new Date().toISOString();

async function connect(
  edit = false,
  caller: {
    token?: string;
    credential?: string;
  } = {},
) {
  const calls: string[] = [];
  const { token } = {
    ...options,
    ...caller,
  };
  const server = createServer({
    ...options,
    ...caller,
    scopes: new Set(edit ? ["library:read", "library:write", "uploads"] : ["library:read"]),
    transport: async (input, init) => {
      const url = new Request(input).url;
      calls.push(url);
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + token);
      function ok(data: unknown) {
        return Response.json({ ok: true, data });
      }
      if (url.endsWith("/api/library/revision")) {
        return ok({ revision: 5 });
      }
      if (url.includes("/api/library/search?")) {
        const found = new URL(url).searchParams.get("query") === "abc";
        return ok({
          revision: 5,
          total: found ? 1 : 0,
          results: found ? [{ id, kind: "artist", title: "ＡＢＣ" }] : [],
        });
      }
      if (url.endsWith("/api/library/entities")) {
        const { ids } = JSON.parse(typeof init.body === "string" ? init.body : "") as {
          ids: string[];
        };
        return ok({
          revision: 5,
          next: null,
          entities: ids.includes(id)
            ? [
                {
                  entityType: "artist",
                  id,
                  name: "ＡＢＣ",
                  aliases: ["Other name"],
                  description: "",
                  artwork: null,
                  heroBackground: null,
                  revision: 3,
                  createdAt: date,
                  updatedAt: date,
                },
              ]
            : [],
        });
      }
      if (url.includes("/api/uploads")) {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "");
        if (url.endsWith("/uploads")) {
          expect(body).toMatchObject({
            kind: "image",
            imageOwner: { type: "artist", id },
            imageRole: null,
            imageName: "Portrait",
          });
          if (body.byteSize >= 64 * 1024 * 1024) {
            return ok({
              mode: "multipart",
              sourceId: id,
              sourceFileId: user,
              uploadId: "upload-1",
              partSize: 64 * 1024 * 1024,
              expiresAt: date,
            });
          }
          return ok({
            mode: "single",
            sourceId: id,
            sourceFileId: user,
            uploadUrl: "https://storage.example/image",
            expiresAt: date,
          });
        }
        if (url.endsWith("/uploads/parts")) {
          expect(body).toEqual({
            sourceFileId: user,
            uploadId: "upload-1",
            parts: [
              { partNumber: 1, byteSize: 64 * 1024 * 1024 },
              { partNumber: 2, byteSize: 1024 },
            ],
          });
          return ok({
            parts: body.parts.map(({ partNumber }: { partNumber: number }) => ({
              partNumber,
              uploadUrl: "https://storage.example/part/" + String(partNumber),
            })),
          });
        }
        if (url.endsWith("/" + id + "/" + user + "/complete")) {
          expect([
            { sourceFileId: user, sha256: "a".repeat(64), parts: [] },
            {
              sourceFileId: user,
              sha256: "a".repeat(64),
              uploadId: "upload-1",
              parts: [
                { partNumber: 1, etag: "e1" },
                { partNumber: 2, etag: "e2" },
              ],
            },
          ]).toContainEqual(body);
          return ok({ outcome: "stored" });
        }
        expect(url).toBe(options.origin + "/api/uploads/" + id + "/commit");
        expect(body).toEqual({ sourceFileIds: [user], transcode: "cloud" });
        return ok({
          job: {
            id,
            label: "Portrait",
            firstFilename: "portrait.png",
            fileCount: 1,
            kind: "transform",
            status: "queued",
            executor: "cloud",
            progress: {
              processed: 0,
              total: 1,
              percent: 0,
            },
            requestedAt: date,
            startedAt: null,
            finishedAt: null,
            updatedAt: date,
          },
        });
      }
      if (url.endsWith("/artist-merge-preview")) {
        expect(init.method).toBe("POST");
        const before = { credits: [{ artistId: id, role: "primary" }] };
        const after = { credits: [{ artistId: user, role: "primary" }] };
        return Response.json({
          ok: true,
          data: {
            revision: 5,
            removedArtist: { id, name: "Source", aliases: [], sortName: null, description: "" },
            retainedArtist: { id: user, name: "Target", previousAliases: [], aliases: ["Source"] },
            albums: [{ id, title: "Record", before, after }],
            tracks: [{ id, title: "Song", before, after }],
            images: [],
          },
        });
      }
      if (url.endsWith("/commands")) {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "");
        expect(body).toMatchObject({
          baseRevision: 5,
          userId: user,
          command:
            body.command.type === "artist.merge"
              ? { type: "artist.merge", sourceArtistId: id, targetArtistId: user }
              : body.command.type === "playlist.tracks.add"
                ? { type: "playlist.tracks.add", playlistId: id, trackIds: [user] }
                : body.command.type === "image.role.replace"
                  ? {
                      type: "image.role.replace",
                      owner: { type: "artist", id },
                      imageId: null,
                      role: "heroBackground",
                    }
                  : body.command.type === "album.create"
                    ? {
                        type: "album.create",
                        albumId: expect.any(String),
                        title: "Edition",
                        credits: [{ artistId: id, role: "primary" }],
                      }
                    : { type: "track.update", trackId: id, patch: { title: "New" } },
        });
        return ok({
          commandId: body.commandId,
          outcome: "applied",
          revision: 6,
          eventIds: [],
          errorCode: null,
        });
      }
      return new Response("private error", { status: 401 });
    },
  });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  return { client, calls };
}

it("defaults to read-only and searches on the server", async () => {
  const { client } = await connect();
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("update_track");
    const result = await client.callTool({ name: "search_library", arguments: { query: "abc" } });
    expect(JSON.stringify(result)).toContain("ＡＢＣ");
    const failure = await client.callTool({ name: "list_jobs", arguments: {} });
    expect(failure.isError).toBe(true);
    expect(JSON.stringify(failure)).not.toContain("private error");
  } finally {
    await client.close();
  }
});

it("rejects stale edits and applies a validated command to the authenticated account", async () => {
  const { client, calls } = await connect(true);
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("update_track");
    const update = (baseRevision: number) =>
      client.callTool({
        name: "update_track",
        arguments: { trackId: id, baseRevision, patch: { title: "New" } },
      });
    expect((await update(4)).isError).toBe(true);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(await update(5))).toContain("applied");
    expect(calls).toHaveLength(3);
    const created = await client.callTool({
      name: "create_album",
      arguments: {
        baseRevision: 5,
        title: "Edition",
        credits: [{ artistId: id, role: "primary" }],
      },
    });
    expect(JSON.stringify(created)).toContain("createdId");
  } finally {
    await client.close();
  }
});

it("rejects plaintext remote origins and embedded credentials", () => {
  for (const origin of [
    "http://remote.example",
    "https://user@remote.example",
    "https://remote.example/path",
  ]) {
    expect(() => createServer({ ...options, origin })).toThrow();
  }
});

it("serves a stateless Streamable HTTP initialization", async () => {
  const response = await serveMcp(
    new Request(options.origin + "/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    }),
    options,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      serverInfo: {
        name: "streamist",
        title: "Streamist",
        version: packageJson.version,
      },
    },
  });
});

it("stages artwork, submits stored files for conversion and revision-checks role changes", async () => {
  const { client, calls } = await connect(true);
  const owner = { type: "artist", id };
  const sha256 = "a".repeat(64);
  try {
    const prepare = (byteSize: number, ownerId = id) =>
      client.callTool({
        name: "prepare_image_upload",
        arguments: {
          owner: { ...owner, id: ownerId },
          sha256,
          crc32: 0,
          byteSize,
          name: "Portrait",
          filename: "portrait.png",
        },
      });
    expect((await prepare(2 * 1024 * 1024 * 1024 + 1)).isError).toBe(true);
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(await prepare(1024, user))).toContain("missing");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(await prepare(1024))).toContain("https://storage.example/image");
    const finish = await client.callTool({
      name: "finish_image_upload",
      arguments: { sourceId: id, sourceFileId: user, sha256 },
    });
    expect(JSON.stringify(finish)).toContain("queued");
    expect(calls).toHaveLength(5);
    const multipart = JSON.stringify(await prepare(64 * 1024 * 1024 + 1024));
    expect(multipart).toContain("https://storage.example/part/2");
    expect(multipart).toContain("upload-1");
    const finishParts = await client.callTool({
      name: "finish_image_upload",
      arguments: {
        sourceId: id,
        sourceFileId: user,
        sha256,
        uploadId: "upload-1",
        parts: [
          { partNumber: 1, etag: "e1" },
          { partNumber: 2, etag: "e2" },
        ],
      },
    });
    expect(JSON.stringify(finishParts)).toContain("queued");
    const clear = (baseRevision: number) =>
      client.callTool({
        name: "set_image_role",
        arguments: { baseRevision, owner, imageId: null, role: "heroBackground" },
      });
    expect(JSON.stringify(await clear(4))).toContain("conflict");
    expect(JSON.stringify(await clear(5))).toContain("applied");
  } finally {
    await client.close();
  }
});

it("only exposes image reads in read-only mode", async () => {
  const { client } = await connect();
  try {
    expect(
      (await client.listTools()).tools.map((t) => t.name).filter((n) => n.includes("image")),
    ).toEqual(["list_images"]);
    expect(
      JSON.stringify(
        await client.callTool({
          name: "list_images",
          arguments: { owner: { type: "artist", id } },
        }),
      ),
    ).toContain("images");
  } finally {
    await client.close();
  }
});

it("binds merge confirmation to the preview direction and revision", async () => {
  const { client, calls } = await connect(true);
  try {
    const pair = { sourceArtistId: id, targetArtistId: user };
    const preview = await client.callTool({
      name: "preview_artist_merge",
      arguments: { ...pair, limit: 1 },
    });
    const content = preview.content as { text: string }[];
    const impact = JSON.parse(content[0]!.text);
    expect(impact).toMatchObject({
      revision: 5,
      counts: { tracks: 1, albums: 1, images: 0 },
      nextOffset: 1,
      changes: [{ album: { title: "Record" } }],
    });
    const args = { ...pair, baseRevision: 5, previewKey: impact.previewKey };
    const merge = (changes: Record<string, unknown>) =>
      client.callTool({ name: "merge_artists", arguments: { ...args, ...changes } });
    expect((await merge({ sourceArtistId: user, targetArtistId: id })).isError).toBe(true);
    expect((await merge({ baseRevision: 6 })).isError).toBe(true);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(await merge({}))).toContain("applied");
    expect(
      JSON.stringify(
        await client.callTool({
          name: "add_playlist_tracks",
          arguments: { playlistId: id, trackIds: [user], baseRevision: 5 },
        }),
      ),
    ).toContain("applied");
  } finally {
    await client.close();
  }
});

it("keeps a merge preview through a renewal of the app's token, but not for another app", async () => {
  const pair = {
    sourceArtistId: id,
    targetArtistId: user,
  };
  const call = async (
    caller: { token: string; credential: string },
    name: string,
    args: Record<string, unknown>,
  ) => {
    const { client } = await connect(true, caller);
    try {
      const { content } = await client.callTool({
        name,
        arguments: args,
      });
      return JSON.parse((content as { text: string }[])[0]!.text);
    } finally {
      await client.close();
    }
  };
  const { revision, previewKey } = await call(
    {
      token: "a".repeat(43),
      credential: "grant:a",
    },
    "preview_artist_merge",
    pair,
  );
  const merge = (caller: { token: string; credential: string }) =>
    call(caller, "merge_artists", { ...pair, baseRevision: revision, previewKey });
  expect(
    await merge({
      token: "b".repeat(43),
      credential: "grant:b",
    }),
  ).toEqual({
    outcome: "preview_required",
  });
  expect(
    await merge({
      token: "b".repeat(43),
      credential: "grant:a",
    }),
  ).toMatchObject({
    outcome: "applied",
  });
});

it("offers playback tools with the playback scope and reports commands with nowhere to play", async () => {
  const device = randomUUIDv7();
  const track = randomUUIDv7();
  const bodies: unknown[] = [];
  const overview = {
    serverTime: 10_000,
    devices: [
      { deviceId: device, name: "Desk", kind: "web", canPlay: true, volume: 0.5, active: true },
    ],
    session: {
      revision: 4,
      generation: 1,
      history: [],
      activeDeviceId: device,
      activeConnectionId: "c",
      lastActiveDeviceId: device,
      state: {
        queue: {
          id: "q",
          context: null,
          trackIds: [track],
          startedAt: "2026-01-01T00:00:00.000Z",
          start: 0,
          seed: null,
          ops: [],
          current: 0,
          currentTrackId: track,
        },
        playing: true,
        positionMs: 1_000,
        anchorAt: 4_000,
        repeat: "off",
        shuffled: false,
      },
    },
  };
  const server = createServer({
    ...options,
    scopes: new Set(["library:read", "playback"]),
    transport: async (input, init) => {
      const url = new Request(input).url;
      if (url.endsWith("/api/playback")) {
        return Response.json({ ok: true, data: overview });
      }
      bodies.push(JSON.parse(typeof init.body === "string" ? init.body : ""));
      return bodies.length === 1
        ? Response.json({ ok: true, data: overview })
        : Response.json(
            { error: { message: "No device is playing.", status: 409, code: "no_active_device" } },
            { status: 409 },
          );
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["get_playback", "control_playback", "transfer_playback"]),
    );
    const state = await client.callTool({ name: "get_playback", arguments: {} });
    // The position is read as of the hub's clock: 1 s at the anchor plus 6 s since.
    expect(JSON.stringify(state)).toContain('\\"positionMs\\":7000');
    const [content] = state.content as [{ text: string }];
    expect(JSON.parse(content.text)).toMatchObject({
      serverTime: 10_000,
      activeConnectionId: "c",
      pausedAt: null,
      revision: 4,
      generation: 1,
    });
    await client.callTool({
      name: "control_playback",
      arguments: { command: { type: "pause" } },
    });
    const refused = await client.callTool({
      name: "control_playback",
      arguments: { command: { type: "play" } },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("no_active_device");
    expect(bodies).toEqual([
      { type: "command", command: { type: "pause" } },
      { type: "command", command: { type: "play" } },
    ]);
  } finally {
    await client.close();
  }
});

it("hides playback tools without the playback scope", async () => {
  const { client } = await connect();
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("get_playback");
  } finally {
    await client.close();
  }
});

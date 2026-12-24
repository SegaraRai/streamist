import { expect, it } from "vite-plus/test";

import { agentToolHandlers } from "./agent-tool-runner.ts";
import { EMPTY_SESSION } from "./playback-hub.ts";
import { heldScopes } from "./scopes.ts";
import { searchReadings } from "./search/index.ts";

function handlers(answer: (path: string) => Response) {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  const tools = agentToolHandlers({
    async fetch(path, init) {
      requests.push({
        path,
        method: init.method,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return answer(path);
    },
    userId: "01934c3a-0000-7000-8000-000000000001",
    newId: () => "01934c3a-0000-7000-8000-000000000003",
    searchReadings: () => searchReadings,
    scopes: heldScopes({ owner: true, browser: false }),
    previewSecret: "secret",
  });
  return { tools, requests };
}

it("makes an invitation link and answers with its URL", async () => {
  const created = {
    invitation: {
      id: "i1",
      username: "guest",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-08T00:00:00.000Z",
    },
    url: "https://streamist.example/register#code=abc",
    replaced: false,
  };
  const { tools, requests } = handlers(() => Response.json({ ok: true, data: created }));
  expect(await tools.create_invitation({ username: "guest" })).toEqual({
    value: { outcome: "created", ...created },
    isError: false,
  });
  expect(requests).toEqual([
    { path: "/manage/instance/invitations", method: "POST", body: { username: "guest" } },
  ]);
});

it("tells the agent why an invitation link was refused", async () => {
  const { tools } = handlers(() =>
    Response.json({ error: { message: "", code: "username_unavailable" } }, { status: 409 }),
  );
  expect(await tools.create_invitation({ username: "guest" })).toEqual({
    value: { outcome: "username_unavailable" },
    isError: true,
  });
});

it("revokes an invitation link, or says it is gone", async () => {
  const open = handlers(() => Response.json({ ok: true, data: { revoked: true } }));
  expect(await open.tools.revoke_invitation({ invitationId: "i/1" })).toMatchObject({
    value: { outcome: "revoked" },
  });
  expect(open.requests[0]).toMatchObject({
    path: "/manage/instance/invitations/i%2F1",
    method: "DELETE",
  });
  const gone = handlers(() => Response.json({ error: "" }, { status: 404 }));
  expect(await gone.tools.revoke_invitation({ invitationId: "i1" })).toEqual({
    value: { outcome: "not_found" },
    isError: true,
  });
});

it("deletes an album through a library command against the revision the agent read", async () => {
  const { tools, requests } = handlers(() =>
    Response.json({
      ok: true,
      data: {
        revision: 7,
        commandId: "01934c3a-0000-7000-8000-000000000003",
        outcome: "applied",
        eventIds: [],
        errorCode: null,
      },
    }),
  );
  const albumId = "01934c3a-0000-7000-8000-000000000009";
  expect(await tools.delete_album({ albumId: albumId as never, baseRevision: 7 })).toMatchObject({
    isError: false,
  });
  expect(requests[1]).toMatchObject({
    path: "/manage/library/commands",
    body: {
      baseRevision: 7,
      command: {
        type: "album.delete",
        albumId,
      },
    },
  });
});

it("imports music in three steps: stage, finish, commit", async () => {
  const sourceId = "01934c3a-0000-7000-8000-00000000000a";
  const sourceFileId = "01934c3a-0000-7000-8000-00000000000b";
  const answers = [
    {
      mode: "single",
      sourceId,
      sourceFileId,
      uploadUrl: "https://r2.example/u",
      expiresAt: "2026-01-01T00:00:00.000Z",
    },
    { outcome: "stored" },
    {
      job: {
        id: "01934c3a-0000-7000-8000-00000000000c",
        label: "a.flac",
        kind: "ingest",
        status: "queued",
        progress: {
          processed: 0,
          total: 1,
          percent: 0,
        },
        firstFilename: "a.flac",
        fileCount: 1,
        executor: "cloud",
        requestedAt: "2026-01-01T00:00:00.000Z",
        startedAt: null,
        finishedAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ];
  const { tools, requests } = handlers(() =>
    Response.json({
      ok: true,
      data: answers.shift(),
    }),
  );
  await tools.prepare_import_upload({
    filename: "a.flac",
    byteSize: 4,
  });
  await tools.finish_import_upload({
    sourceId: sourceId as never,
    sourceFileId: sourceFileId as never,
  });
  expect(
    await tools.commit_import({
      sourceId: sourceId as never,
      sourceFileIds: [sourceFileId as never],
    }),
  ).toMatchObject({
    value: {
      job: {
        status: "queued",
      },
    },
    isError: false,
  });
  expect(requests.map(({ path }) => path)).toEqual([
    "/uploads",
    `/uploads/${sourceId}/${sourceFileId}/complete`,
    `/uploads/${sourceId}/commit`,
  ]);
  // The server takes the kind from the extension, and its type only from known formats.
  expect(requests[0]?.body).toEqual({ filename: "a.flac", byteSize: 4, kind: "audio" });
  expect(requests[2]?.body).toEqual({
    sourceFileIds: [sourceFileId],
    transcode: "cloud",
  });
});

it("says when a profile is gone", async () => {
  const { tools, requests } = handlers(() =>
    Response.json(
      {
        error: "",
      },
      {
        status: 404,
      },
    ),
  );
  expect(await tools.delete_profile({ profileId: "01934c3a-0000-7000-8000-00000000000d" })).toEqual(
    {
      value: {
        outcome: "not_found",
      },
      isError: true,
    },
  );
  expect(requests[0]).toMatchObject({
    method: "DELETE",
  });
});

it("lists the query tables without asking the server", async () => {
  const { tools, requests } = handlers(() => Response.json({}));
  const { value } = await tools.get_library_schema({});
  expect(requests).toEqual([]);
  expect((value as { tables: { name: string }[] }).tables.map(({ name }) => name)).toContain(
    "tracks",
  );
});

it("runs a query and lets the agent fix the one it got wrong", async () => {
  const answer = {
    revision: 3,
    columns: ["track_id"],
    rows: [["01934c3a-0000-7000-8000-000000000010"]],
    idColumns: [{ column: "track_id", kind: "track" }],
    truncated: false,
  };
  const ran = handlers(() =>
    Response.json({
      ok: true,
      data: answer,
    }),
  );
  expect(await ran.tools.query_library({ sql: "SELECT id AS track_id FROM tracks" })).toEqual({
    value: {
      ...answer,
      note: expect.any(String),
    },
    isError: false,
  });
  expect(ran.requests).toEqual([
    {
      path: "/library/query",
      method: "POST",
      body: {
        sql: "SELECT id AS track_id FROM tracks",
      },
    },
  ]);

  // The agent reads why a query failed, and whether changing it would help.
  for (const [status, code, message] of [
    [400, "invalid_query", "no such column: nope"],
    [422, "query_timeout", "The query took too long."],
    [503, "query_unavailable", "The query did not run."],
  ] as const) {
    const failed = handlers(() =>
      Response.json(
        {
          error: {
            message,
            status,
            code,
          },
        },
        {
          status,
        },
      ),
    );
    expect(await failed.tools.query_library({ sql: "SELECT nope FROM tracks" })).toEqual({
      value: {
        error: message,
        code,
      },
      isError: true,
    });
  }
});

it("batch-updates tracks by explicit IDs and rejects ambiguous selectors", async () => {
  const trackA = "01934c3a-0000-7000-8000-000000000010" as never;
  const trackB = "01934c3a-0000-7000-8000-000000000011" as never;
  const tagId = "01934c3a-0000-7000-8000-000000000020" as never;
  const { tools, requests } = handlers(() =>
    Response.json({
      ok: true,
      data: {
        commandId: "01934c3a-0000-7000-8000-000000000099",
        outcome: "applied",
        revision: 3,
        eventIds: ["e1", "e2"],
        errorCode: null,
      },
    }),
  );
  const bad = await tools.batch_update_tracks({
    baseRevision: 3,
    patch: { genre: "Ambient" },
  });
  expect(bad.isError).toBe(true);
  expect(requests).toEqual([]);

  const ok = await tools.batch_update_tracks({
    trackIds: [trackA, trackB],
    baseRevision: 3,
    patch: { addTagIds: [tagId], genre: "Ambient" },
  });
  expect(ok.isError).toBe(false);
  expect(ok.value).toMatchObject({
    outcome: "applied",
    revision: 3,
    matchedTrackIds: [trackA, trackB],
  });
  expect(requests[1]).toMatchObject({
    path: "/manage/library/commands",
    method: "POST",
    body: {
      baseRevision: 3,
      command: {
        type: "track.batchUpdate",
        trackIds: [trackA, trackB],
        patch: { addTagIds: [tagId], genre: "Ambient" },
      },
    },
  });
});

it("edits only tracks that have the query as it is, though a search finds more", async () => {
  const record = {
    revision: 1,
    createdAt: "2026-07-31T00:00:00.000Z",
    updatedAt: "2026-07-31T00:00:00.000Z",
  };
  const track = (suffix: string, title: string) => ({
    entityType: "track",
    id: `01934c3a-0000-7000-8000-0000000000${suffix}`,
    title,
    albumId: "01934c3a-0000-7000-8000-000000000030",
    credits: [{ artistId: "01934c3a-0000-7000-8000-000000000031", role: "primary" }],
    trackNumber: 1,
    durationMs: 1_000,
    sourceFile: null,
    variants: [],
    analysis: {
      algorithm: "streamist-audio-analysis/1",
      integratedLufs: -14,
      truePeakDbtp: -1,
      loudnessRangeLu: 5,
      audibleStartMs: 0,
      audibleEndMs: 1_000,
      mono: false,
    },
    ...record,
  });
  const read = track("10", "雪の音");
  const katakana = track("12", "ユキ");
  const written = track("11", "ゆき");
  const { tools, requests } = handlers((path) =>
    Response.json({
      ok: true,
      data: path.startsWith("/library/snapshot")
        ? {
            entities: [read, katakana, written],
            revision: 3,
            generatedAt: record.createdAt,
          }
        : {
            commandId: "01934c3a-0000-7000-8000-000000000099",
            outcome: "applied",
            revision: 3,
            eventIds: ["e1"],
            errorCode: null,
          },
    }),
  );
  expect(
    (
      await tools.search_library({
        query: "ゆき",
      })
    ).value,
  ).toMatchObject({
    results: [{ id: katakana.id }, { id: written.id }, { id: read.id }],
  });
  const edited = await tools.batch_update_tracks({
    query: "ゆき",
    baseRevision: 3,
    patch: {
      genre: "Ambient",
    },
  });
  expect(edited.value).toMatchObject({
    outcome: "applied",
  });
  expect(requests.filter(({ method }) => method === "POST")).toMatchObject([
    {
      body: {
        command: {
          type: "track.batchUpdate",
          trackIds: [written.id],
        },
      },
    },
  ]);
});

it("runs a tool as the profile it names, and says which one answered", async () => {
  const kids = {
    id: "019b2b6c-0000-7000-8000-000000000002",
    name: "Kids",
    kind: "managed",
    defaultVisibility: "hidden",
    policyRevision: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const owner = {
    ...kids,
    id: "019b2b6c-0000-7000-8000-000000000001",
    name: "Me",
    kind: "owner",
  };
  const seen: {
    path: string;
    profile: string | null;
  }[] = [];
  const tools = agentToolHandlers({
    async fetch(path, init) {
      seen.push({
        path,
        profile: new Headers(init.headers).get("x-streamist-profile"),
      });
      return path === "/manage/profiles"
        ? Response.json({
            ok: true,
            data: {
              profiles: [owner, kids],
              activeProfileId: owner.id,
            },
          })
        : Response.json({
            ok: true,
            data: {
              serverTime: 0,
              devices: [],
              session: EMPTY_SESSION,
            },
          });
    },
    userId: "01934c3a-0000-7000-8000-000000000001",
    newId: () => "01934c3a-0000-7000-8000-000000000003",
    searchReadings: () => searchReadings,
    scopes: heldScopes({
      owner: true,
      browser: false,
    }),
    previewSecret: "secret",
  });

  // Without a profile the tool asks nothing more and names none: the caller's default answers.
  const plain = await tools.get_playback({});
  expect(plain.value).not.toHaveProperty("profile");
  expect(seen).toEqual([{ path: "/playback", profile: null }]);

  seen.length = 0;
  const asKids = await tools.get_playback({
    profile: "kids",
  });
  expect(asKids).toMatchObject({
    isError: false,
    value: {
      profile: {
        id: kids.id,
        name: "Kids",
        kind: "managed",
      },
      devices: [],
    },
  });
  expect(seen).toEqual([
    { path: "/manage/profiles", profile: null },
    { path: "/playback", profile: kids.id },
  ]);

  const unknown = await tools.get_playback({
    profile: "Work",
  });
  expect(unknown).toMatchObject({
    isError: true,
    value: {
      outcome: "unknown_profile",
    },
  });
});

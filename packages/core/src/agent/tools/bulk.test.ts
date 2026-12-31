import { describe, expect, it } from "vite-plus/test";

import { handlers } from "../test-fixtures.ts";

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

it("updates tracks matching a query, enforcing the single-batch limit", async () => {
  const trackA = "01934c3a-0000-7000-8000-000000000010";
  const matching = {
    revision: 3,
    total: 1,
    trackIds: [trackA],
  };
  const { tools, requests } = handlers((path) =>
    Response.json({
      ok: true,
      data: path.startsWith("/library/tracks/matching")
        ? matching
        : {
            commandId: "01934c3a-0000-7000-8000-000000000099",
            outcome: "applied",
            revision: 3,
            eventIds: ["e1"],
            errorCode: null,
          },
    }),
  );
  const edit = () =>
    tools.batch_update_tracks({
      query: "ゆき tag:bgm",
      baseRevision: 3,
      patch: {
        genre: "Ambient",
      },
    });
  expect((await edit()).value).toMatchObject({
    outcome: "applied",
  });
  expect(new URLSearchParams(requests[0]!.path.split("?")[1]).get("query")).toBe("ゆき tag:bgm");
  expect(requests.filter(({ method }) => method === "POST")).toMatchObject([
    {
      body: {
        command: {
          type: "track.batchUpdate",
          trackIds: [trackA],
        },
      },
    },
  ]);

  matching.total = 10_001;
  requests.length = 0;
  expect(await edit()).toMatchObject({
    isError: true,
    value: {
      matched: 10_001,
    },
  });
  expect(requests.filter(({ method }) => method === "POST")).toEqual([]);
});

describe("change previews", () => {
  const ids = Array.from(
    { length: 6 },
    (_, index) => `01934c3a-0000-7000-8000-0000000001${String(index)}0`,
  ) as never[];
  const [source, target, first, second, tag, artist] = ids as [
    never,
    never,
    never,
    never,
    never,
    never,
  ];
  const mergedFields = {
    tagIds: [],
    releaseDate: null,
    description: "",
    discs: [],
  };
  const merge = {
    revision: 5,
    removedAlbum: {
      ...mergedFields,
      id: source,
      title: "Source",
      sortTitle: null,
      titleLanguage: null,
      credits: [
        {
          artistId: artist,
          role: "primary",
        },
      ],
    },
    retainedAlbum: {
      id: target,
      title: "Target",
      trackCount: 3,
      before: mergedFields,
      after: {
        ...mergedFields,
        tagIds: [tag],
      },
    },
    lostDiscs: [],
    tracks: [first, second].map((trackId, index) => ({
      id: trackId,
      title: `Song ${String(index)}`,
      previousDiscNumber: 1,
      discNumber: 2,
      trackNumber: index + 1,
      previousReleaseDate: null,
      releaseDate: null,
    })),
    images: [],
    deletedArtists: [
      {
        id: artist,
        name: "Guest",
      },
    ],
  };
  const batch = {
    revision: 5,
    tracks: [
      {
        id: first,
        title: "One",
        before: { genre: null },
        after: { genre: "Ambient" },
      },
      {
        id: second,
        title: "Two",
        before: {},
        after: {},
      },
    ],
    deletedArtists: [],
  };
  const applied = {
    commandId: "01934c3a-0000-7000-8000-000000000099",
    outcome: "applied",
    revision: 6,
    eventIds: ["e1"],
    errorCode: null,
  };
  const open = (
    matching: object = {
      total: 0,
      trackIds: [],
      revision: 5,
    },
  ) =>
    handlers((path) =>
      Response.json({
        ok: true,
        data: path.includes("album-merge-preview")
          ? merge
          : path.includes("track-batch-preview")
            ? batch
            : path.startsWith("/library/tracks/matching")
              ? {
                  ...matching,
                  ...(path.endsWith("query=none") && { total: 0, trackIds: [] }),
                }
              : path.endsWith("/commands")
                ? applied
                : {
                    revision: 5,
                  },
      }),
    );

  it("requires a matching preview key and revision before merging albums", async () => {
    const { tools, requests } = open();
    const pair = {
      sourceAlbumId: source,
      targetAlbumId: target,
      discNumbers: [{ from: 1, to: 2 }],
    };
    const preview = (
      await tools.preview_album_merge({
        ...pair,
        limit: 1,
      })
    ).value as {
      previewKey: string;
    };
    expect(preview).toMatchObject({
      revision: 5,
      counts: {
        tracks: 2,
        images: 0,
      },
      moves: [
        {
          track: {
            id: first,
          },
        },
      ],
      nextOffset: 1,
      deletedArtists: [
        {
          name: "Guest",
        },
      ],
    });
    const key = {
      baseRevision: 5,
      previewKey: preview.previewKey,
    };
    for (const other of [
      { ...pair, sourceAlbumId: target, targetAlbumId: source, ...key },
      { ...pair, ...key, discNumbers: [] },
      { ...pair, ...key, baseRevision: 6 },
      { ...pair, ...key, previewKey: "x".repeat(43) },
    ]) {
      expect(await tools.merge_albums(other)).toEqual({
        value: {
          outcome: "preview_required",
        },
        isError: true,
      });
    }
    expect(requests.map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: "/manage/library/album-merge-preview",
        body: pair,
      },
    ]);
    await tools.merge_albums({
      ...pair,
      ...key,
    });
    expect(requests.at(-1)).toMatchObject({
      body: {
        baseRevision: 5,
        command: {
          type: "album.merge",
          ...pair,
        },
      },
    });
  });

  it("creates IDs for new artists in a split preview and binds the split to its fields", async () => {
    const line = (artistLine: string) => ({ credits: [], artistLine });
    const { tools, requests } = handlers((path) =>
      Response.json({
        ok: true,
        data: path.includes("artist-split-preview")
          ? {
              revision: 5,
              sourceArtist: { id: source, name: "A & B", deleted: true, aliases: [] },
              creditedAs: [{ creditedAs: null, albums: 0, tracks: 2, split: true }],
              artists: [],
              albums: [],
              tracks: [
                { id: first, title: "One", before: line("A & B"), after: line("A & B") },
                { id: second, title: "Two", before: line("A & B"), after: line("A, B") },
              ],
            }
          : path.endsWith("/commands")
            ? applied
            : { revision: 5 },
      }),
    );
    const input = {
      sourceArtistId: source,
      creditedAs: [null],
      parts: [{ artistId: target }, { createName: "B", leadingJoin: " & " }],
    };
    expect(
      await tools.preview_artist_split({ ...input, parts: [{ artistId: target }, {}] }),
    ).toMatchObject({ isError: true });
    const preview = (await tools.preview_artist_split({ ...input, limit: 1 })).value as {
      previewKey: string;
      parts: { artistId: typeof target; createName?: string }[];
    };
    // The track whose artist line changes comes first.
    expect(preview).toMatchObject({
      counts: { tracks: 2, artistLinesChanged: 1 },
      changes: [{ lineChanged: true, track: { id: second } }],
      nextOffset: 1,
      parts: [{ artistId: target }, { artistId: expect.any(String), createName: "B" }],
    });
    const split = {
      ...input,
      parts: preview.parts,
      baseRevision: 5,
      previewKey: preview.previewKey,
    };
    for (const change of [{ creditedAs: [null, "A and B"] }, { baseRevision: 6 }]) {
      expect(await tools.split_artist({ ...split, ...change })).toMatchObject({
        value: { outcome: "preview_required" },
      });
    }
    await tools.split_artist(split);
    expect(requests.at(-1)).toMatchObject({
      body: { baseRevision: 5, command: { type: "artist.split", parts: preview.parts } },
    });
  });

  it("paginates track batch-update previews", async () => {
    const { tools, requests } = open();
    const input = {
      trackIds: [first, second],
      patch: {
        genre: "Ambient",
      },
    };
    expect(
      (
        await tools.preview_batch_update({
          ...input,
          limit: 1,
        })
      ).value,
    ).toEqual({
      revision: 5,
      counts: {
        tracks: 2,
        changed: 1,
      },
      deletedArtists: [],
      tracks: [batch.tracks[0]],
      nextOffset: 1,
    });
    expect(requests).toEqual([
      {
        path: "/manage/library/track-batch-preview",
        method: "POST",
        body: input,
      },
    ]);
    expect(
      (
        await tools.preview_batch_update({
          patch: input.patch,
        })
      ).isError,
    ).toBe(true);
  });

  it("rejects query previews on revision mismatch and returns empty counts when no tracks match", async () => {
    const found = (revision: number) => ({
      revision,
      total: 1,
      trackIds: [first],
    });
    const patch = {
      genre: "Ambient",
    };
    const { tools, requests } = open(found(5));
    expect(
      (
        await tools.preview_batch_update({
          query: "one",
          patch,
        })
      ).isError,
    ).toBe(false);
    expect(requests.at(-1)).toMatchObject({
      body: {
        trackIds: [first],
      },
    });
    expect(
      (
        await tools.preview_batch_update({
          query: "none",
          patch,
        })
      ).value,
    ).toMatchObject({
      counts: {
        tracks: 0,
        changed: 0,
      },
    });
    expect(
      await open(found(4)).tools.preview_batch_update({
        query: "one",
        patch,
      }),
    ).toEqual({
      value: {
        outcome: "conflict",
        revision: 5,
      },
      isError: true,
    });
  });

  it("returns the rejection error code when the server rejects a preview", async () => {
    const { tools } = handlers(() =>
      Response.json(
        {
          error: {
            message: "tag_not_found",
            status: 422,
          },
        },
        {
          status: 422,
        },
      ),
    );
    expect(
      await tools.preview_batch_update({
        trackIds: [first],
        patch: {
          genre: "A",
        },
      }),
    ).toEqual({
      value: {
        outcome: "rejected",
        errorCode: "tag_not_found",
      },
      isError: true,
    });
  });
});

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

it("updates only tracks matching the literal query, excluding phonetic and kana-variant matches", async () => {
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
      language: null,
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
      discNumber: 1,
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
    snapshot: object = {
      entities: [],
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
            : path.startsWith("/library/snapshot")
              ? { generatedAt: "2026-07-31T00:00:00.000Z", ...snapshot }
              : path.endsWith("/commands")
                ? applied
                : { revision: 5 },
      }),
    );

  it("requires a matching preview key and revision before merging albums", async () => {
    const { tools, requests } = open();
    const pair = {
      sourceAlbumId: source,
      targetAlbumId: target,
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
      { sourceAlbumId: target, targetAlbumId: source, ...key },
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
    expect(requests.filter(({ method }) => method === "POST")).toEqual([]);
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
      entities: [
        {
          entityType: "track",
          id: first,
          title: "One",
          albumId: source,
          credits: [{ artistId: artist, role: "primary" }],
          trackNumber: 1,
          durationMs: 1_000,
          sourceFile: null,
          variants: [],
          analysis: {
            algorithm: "streamist-audio-analysis/1",
            integratedLufs: null,
            truePeakDbtp: null,
            loudnessRangeLu: null,
            audibleStartMs: 0,
            audibleEndMs: 1_000,
            mono: false,
          },
          revision: 1,
          createdAt: "2026-07-31T00:00:00.000Z",
          updatedAt: "2026-07-31T00:00:00.000Z",
        },
      ],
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

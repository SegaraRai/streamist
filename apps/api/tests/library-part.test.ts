import { randomUUIDv7 } from "node:crypto";

import { BootstrapResponseSchema } from "@streamist/core/api";
import type { PublicLibraryEntity } from "@streamist/core/library";
import {
  PART_LIST_LENGTH,
  type LibraryView,
  type LibraryViewOptions,
} from "@streamist/core/library-part";
import { EMPTY_SESSION, startSharedQueue } from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import { expect, it, vi } from "vite-plus/test";

import { servePage } from "../src/library/page.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import type { PlaybackOverview } from "../src/playback/durable-object.ts";
import { createTrack, data, openLibrary } from "./library-fixtures.ts";
import { wholeLibrary } from "./whole-library.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

/** A library of `count` albums with two tracks each, a playlist and a tag. */
async function libraryOf(count: number) {
  const { db, library: lib } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const record = {
    userId,
    revision: 0,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
  const artists = Array.from({ length: 70 }, (_, index) => ({
    entityType: "artist",
    id: randomUUIDv7(),
    name: `Artist ${String(index)}`,
    ...record,
  }));
  const tag = { entityType: "tag", id: randomUUIDv7(), name: "Live", ...record };
  const albums = Array.from({ length: count }, (_, index) => ({
    entityType: "album",
    id: randomUUIDv7(),
    title: `Album ${String(index)}`,
    credits: [{ artistId: artists[index % artists.length]!.id, role: "primary" }],
    tagIds: index === 0 ? [tag.id] : [],
    ...record,
    createdAt: new Date(Date.UTC(2024, 0, 1 + index)).toISOString(),
  }));
  data(
    await lib.importLibraryBatch({
      batchId: "library",
      userId,
      batch: { entities: [...artists, tag, ...albums] },
    }),
  );
  const tracks: { id: string; albumId: string }[] = [];
  for (const { id: albumId, credits } of albums) {
    for (let index = 0; index < 2; index++) {
      const track = {
        id: randomUUIDv7(),
        title: "Song",
        albumId,
        artistId: credits[0]!.artistId,
      };
      createTrack(lib, { userId, revision: lib.revision(), track });
      tracks.push(track);
    }
  }
  const playlistId = randomUUIDv7();
  data(
    lib.execute(caller, {
      commandId: randomUUIDv7(),
      userId,
      baseRevision: lib.revision(),
      createdAt: record.createdAt,
      command: {
        type: "playlist.create",
        playlistId,
        title: "Playlist",
        trackIds: [tracks[5]!.id, tracks[0]!.id],
      },
    }),
  );
  const read = async (
    view: LibraryView,
    profileId: string | null = null,
    options: LibraryViewOptions = {},
  ) => {
    const response = servePage(lib, { ...caller, profileId }, view, options, {
      session: bootstrapSession(caller.userId),
      overview: null,
    });
    return parseBootstrap(await response.json()).library;
  };
  return { db, lib, caller, artists, albums, tag, tracks, playlistId, read };
}

const ids = (entities: readonly PublicLibraryEntity[], type: PublicLibraryEntity["entityType"]) =>
  entities.filter(({ entityType }) => entityType === type).map(({ id }) => id as string);

it("returns page data for each view of a large library", async () => {
  const { db, lib, albums, artists, tag, tracks, playlistId, read } = await libraryOf(100);
  try {
    const wholeById = new Map(wholeLibrary(lib).map((entity) => [entity.id as string, entity]));
    const counts = { album: 100, artist: 70, playlist: 1, track: 200, tag: 1 };

    const listed = await read("albums");
    expect(listed.part).toMatchObject({ view: "albums", counts });
    const newest = albums.toReversed().slice(0, PART_LIST_LENGTH);
    expect(new Set(ids(listed.entities, "album"))).toEqual(new Set(newest.map(({ id }) => id)));
    expect(listed.part?.trackCounts[newest[0]!.id]).toBe(2);
    expect(ids(listed.entities, "track")).toEqual([]);

    const album = await read(`collection:${albums[0]!.id}`);
    expect(ids(album.entities, "album")).toEqual([albums[0]!.id]);
    expect(new Set(ids(album.entities, "track"))).toEqual(
      new Set(tracks.slice(0, 2).map(({ id }) => id)),
    );
    expect(ids(album.entities, "artist")).toEqual([artists[0]!.id]);
    expect(ids(album.entities, "tag")).toEqual([tag.id]);
    // The page only references this artist; their other album is not included.
    expect(album.part?.albumCounts).toEqual({ [artists[0]!.id]: 2 });

    const playlist = await read(`collection:${playlistId}`);
    expect(new Set(ids(playlist.entities, "track"))).toEqual(
      new Set([tracks[5]!.id, tracks[0]!.id]),
    );
    const artist = await read(`collection:${artists[3]!.id}`);
    expect(artist.part?.trackCounts[artists[3]!.id]).toBe(4);
    expect(artist.part?.trackCounts[albums[3]!.id]).toBe(2);

    const resume = await read("home", null, { recent: ["missing", tracks[133]!.id] });
    expect(ids(resume.entities, "track")).toContain(tracks[133]!.id);
    const home = await read("home");
    expect(ids(home.entities, "track")).toHaveLength(5);
    expect(ids(resume.entities, "track")).toEqual(
      expect.arrayContaining(ids(home.entities, "track")),
    );
    expect(ids(home.entities, "album")).toContain(albums.at(-1)!.id);
    const settings = await read("settings");
    expect(ids(settings.entities, "tag")).toEqual([tag.id]);
    expect(settings.entities).toHaveLength(1);
    expect(settings.part?.tagUsage).toEqual({ [tag.id]: { albums: 1, tracks: 0 } });

    const search = (query: string) => read("search", null, { query });
    // "Artist 17" is credited on two albums, one of which is "Album 17".
    const byArtist = await search("artist 17 ");
    expect(byArtist.part?.search).toEqual({
      query: "artist 17 ",
      counts: { album: 2, artist: 1, playlist: 0, track: 4 },
    });
    expect(ids(byArtist.entities, "artist")).toEqual([artists[17]!.id]);
    expect(byArtist.part?.trackCounts[artists[17]!.id]).toBe(4);
    const tagged = await search("tag:live");
    expect(tagged.part?.search).toMatchObject({ counts: { album: 1, track: 2 } });
    expect(ids(tagged.entities, "album")).toEqual([albums[0]!.id]);
    // Of more than a page lists, the first are here, and the rest is counted.
    const many = await search("album");
    expect(many.part?.search).toMatchObject({ counts: { album: 100, track: 200 } });
    expect(ids(many.entities, "track")).toHaveLength(PART_LIST_LENGTH);
    expect(ids(many.entities, "album")).toEqual(expect.arrayContaining(newest.map(({ id }) => id)));
    expect((await search(" ")).entities).toEqual([]);

    expect((await read("none")).entities).toEqual([]);
    expect((await read("collection:missing")).entities).toEqual([]);

    for (const { entities } of [
      listed,
      album,
      playlist,
      artist,
      home,
      settings,
      tagged,
      many,
      await read("tracks"),
    ]) {
      for (const entity of entities) {
        expect(entity).toEqual(wholeById.get(entity.id));
      }
    }
  } finally {
    db.close();
  }
});

it("excludes profile-hidden entities from partial snapshots and player state", async () => {
  const { db, lib, caller, artists, albums, tracks, read } = await libraryOf(100);
  try {
    const hidden = albums.at(-1)!.id;
    const profile = data(
      lib.createProfile(caller, { name: "Kids", defaultVisibility: "visible" }),
    ) as { id: string };
    data(
      lib.changeProfile(profile.id, {
        type: "replaceRules",
        body: { rules: [{ subjectType: "album", subjectId: hidden, effect: "exclude" }] },
      }),
    );
    const hiddenTrack = tracks.at(-1)!.id as TrackId;
    const visibleTrack = tracks[135]!.id as TrackId;
    const response = servePage(
      lib,
      { ...caller, profileId: profile.id },
      "home",
      { recent: [hiddenTrack, visibleTrack] },
      {
        session: bootstrapSession(caller.userId),
        overview: overviewOf([visibleTrack, hiddenTrack], 1, 10),
      },
    );
    const aggregate = parseBootstrap(await response.json());
    expect(aggregate.profiles.activeProfileId).toBe(profile.id);
    expect(aggregate.playback).toEqual({
      revision: 10,
      currentTrackId: null,
      playing: false,
      trackIds: [visibleTrack],
    });
    // The player shows nothing of a track that the profile hides.
    expect(aggregate.player).toBeNull();
    expect(ids(aggregate.library.entities, "track")).toContain(visibleTrack);
    expect(ids(aggregate.library.entities, "track")).not.toContain(hiddenTrack);
    const listed = await read("albums", profile.id);
    expect(listed.part?.counts).toMatchObject({ album: 99, track: 198 });
    expect(ids(listed.entities, "album")).not.toContain(hidden);
    // For the artist with one hidden album, the profile's count reflects only the visible album.
    expect(listed.part?.albumCounts[artists[29]!.id]).toBe(1);
    expect((await read(`collection:${hidden}`, profile.id)).entities).toEqual([]);
  } finally {
    db.close();
  }
});

it("invalidates cached artist track counts when library data or profile rules change", async () => {
  const { db, lib, caller, artists, albums, tracks, read } = await libraryOf(3);
  try {
    const { id: artistId } = artists[0]!;
    const { id: profileId } = data(
      lib.createProfile(caller, { name: "Kids", defaultVisibility: "visible" }),
    ) as { id: string };
    const counted = async (profile: string | null = null) => {
      const { part } = await read("tracks", profile);
      return [part.trackCounts[artistId], part.creditedTrackCounts[artistId]];
    };
    expect([await counted(), await counted(), await counted(profileId)]).toEqual([
      [2, 2],
      [2, 2],
      [2, 2],
    ]);

    data(
      lib.execute(caller, {
        commandId: randomUUIDv7(),
        userId: caller.userId,
        baseRevision: lib.revision(),
        createdAt: new Date().toISOString(),
        command: { type: "track.delete", trackId: tracks[0]!.id },
      }),
    );
    expect([await counted(), await counted(profileId)]).toEqual([
      [1, 1],
      [1, 1],
    ]);

    data(
      lib.changeProfile(profileId, {
        type: "replaceRules",
        body: { rules: [{ subjectType: "album", subjectId: albums[0]!.id, effect: "exclude" }] },
      }),
    );
    // The artist is no longer referenced by any entity visible to this profile.
    expect([await counted(), await counted(profileId)]).toEqual([
      [1, 1],
      [undefined, undefined],
    ]);
  } finally {
    db.close();
  }
});

it("returns page data for a small library", async () => {
  const { db, read } = await libraryOf(3);
  try {
    const answer = await read("albums");
    expect(answer.part?.view).toBe("albums");
    expect(ids(answer.entities, "album")).toHaveLength(3);
    expect(ids(answer.entities, "track")).toEqual([]);
  } finally {
    db.close();
  }
});

function parseBootstrap(body: unknown) {
  const answer = BootstrapResponseSchema.parse(body);
  if (!answer.ok) {
    throw new Error("Bootstrap failed");
  }
  return answer.data;
}

function bootstrapSession(id: string) {
  const date = "2024-01-01T00:00:00.000Z";
  return {
    user: {
      id,
      username: "owner",
      displayName: '音楽 "Owner"',
      locale: "ja" as const,
      localeSetting: "ja" as const,
      createdAt: date,
      updatedAt: date,
      revision: 0,
    },
    revision: 0,
    instanceOwner: true,
    serverVersion: "1.0.0",
  };
}

it("returns a single revision and absolute media URLs for native apps", async () => {
  const { db, lib, caller } = await libraryOf(3);
  try {
    // Placeholder media path to verify URL rewriting, since these artists have no images or files.
    db.exec("UPDATE artists SET description = '/media/image/one'");
    const read = async (mediaOrigin: string | null) => {
      const response = servePage(
        lib,
        { ...caller, mediaOrigin },
        "artists",
        {},
        {
          session: bootstrapSession(caller.userId),
          overview: null,
        },
      );
      return response.text();
    };
    const page = parseBootstrap(JSON.parse(await read(null)));
    expect(page.session.revision).toBe(page.library.revision);
    expect(page.session.user.revision).toBe(page.library.revision);
    expect(await read(null)).toContain('"/media/');
    const native = await read("https://music.example");
    expect(native).toContain('"https://music.example/media/');
    expect(native).not.toContain('"/media/');
  } finally {
    db.close();
  }
});

const DEVICE = "0198ad68-0e00-7000-8000-00000000a001" as DeviceId;

/** A hub where a device plays one of these tracks, or, without a list, the whole library. */
function overviewOf(
  trackIds: TrackId[] | null,
  index: number,
  revision = 1,
  resolve: () => TrackId[] = () => [],
): PlaybackOverview {
  const startedAt = new Date(Date.now() + 60_000).toISOString();
  const { wire } = startSharedQueue(
    trackIds ? { context: null, trackIds } : { context: { kind: "library", id: null } },
    { index },
    { shuffle: false, resolve, startedAt },
  );
  const history = (trackIds ?? []).map((trackId, position) => ({
    id: String(position),
    trackId,
    startedAt: 0,
  }));
  return {
    serverTime: 5_000,
    devices: [
      {
        deviceId: DEVICE,
        name: "Living room",
        kind: "android",
        canPlay: true,
        volume: 0.5,
        active: true,
      },
    ],
    session: {
      ...EMPTY_SESSION,
      revision,
      activeDeviceId: DEVICE,
      activeConnectionId: "here",
      history,
      state: {
        queue: wire,
        playing: true,
        positionMs: 1_000,
        anchorAt: 2_000,
        repeat: "off",
        shuffled: false,
      },
    },
  };
}

it("includes active playback state and neighboring queue tracks in the page bootstrap response", async () => {
  const { db, lib, caller, tracks } = await libraryOf(100);
  try {
    const read = async (view: LibraryView, overview: PlaybackOverview | null) =>
      parseBootstrap(
        await servePage(
          lib,
          caller,
          view,
          {},
          {
            session: bootstrapSession(caller.userId),
            overview,
          },
        ).json(),
      );
    const order = lib.contextTrackIds(
      caller,
      { kind: "library", id: null },
      new Date(Date.now() + 60_000).toISOString(),
    );
    // The hub names only the context: the server builds the queue as the devices do.
    const { player, library } = await read(
      "settings",
      overviewOf(null, 20, 1, () => order),
    );
    expect(player).toMatchObject({
      playing: true,
      positionMs: 4_000,
      device: { name: "Living room" },
      previous: { index: 19, trackId: order[19] },
      current: { index: 20, trackId: order[20] },
      upcomingCount: 179,
    });
    expect(player?.upcoming[0]).toMatchObject({ index: 21, trackId: order[21] });
    expect(player?.text).toBeUndefined();
    // The page library slice contains only page entities; the player includes its own queue tracks.
    expect(ids(library.entities, "track")).toEqual([]);
    const shown = new Set(ids(player?.entities ?? [], "track"));
    expect(shown).toEqual(
      new Set([order[19], order[20], ...(player?.upcoming ?? []).map(({ trackId }) => trackId)]),
    );
    expect(ids(player?.entities ?? [], "album").length).toBeGreaterThan(0);
    expect(ids(player?.entities ?? [], "artist").length).toBeGreaterThan(0);

    const nowPlaying = await read("now-playing", overviewOf([tracks[0]!.id as TrackId], 0));
    expect(nowPlaying.player?.text).toEqual({ comment: null, lyrics: null });
    expect(nowPlaying.player?.upcoming).toEqual([]);

    expect((await read("albums", null)).player).toBeUndefined();
    const idle = overviewOf([tracks[0]!.id as TrackId], 0);
    expect(
      (await read("albums", { ...idle, session: { ...idle.session, state: null } })).player,
    ).toBeNull();
  } finally {
    db.close();
  }
});

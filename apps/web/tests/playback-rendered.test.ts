import type { PlaybackBackend } from "@streamist/client/playback-backend";
import { libraryIndexOf } from "@streamist/core/library-part";
import {
  EMPTY_SESSION,
  playerLibraryOf,
  playerView,
  startSharedQueue,
  type PlaybackDevice,
  type PlaybackSession,
  type PlayerView,
} from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { libraryContents } from "#lib/library/library-contents.ts";
import { PlayerState, type PlayerHost } from "#lib/playback/player/player-state.svelte.ts";

import { fixtureEntitiesFor } from "../src/fixtures/entities.ts";
import { deviceStub } from "./device-stub.ts";

vi.mock("#lib/api.ts", () => ({
  getTrackText: async () => ({ comment: null, lyrics: null }),
}));

vi.mock("@streamist/client/playback", () => ({
  createPlaybackBackend: async () => new EventTarget() as unknown as PlaybackBackend,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const HERE = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const entities = fixtureEntitiesFor("standard");
const { tracks } = libraryContents(entities);
const ids = tracks.map(({ id }) => id as TrackId);

const ALBUM = {
  kind: "album",
  id: "album",
} as const;

const livingRoom: PlaybackDevice = {
  deviceId: "0198ad68-0e00-7000-8000-00000000a001" as DeviceId,
  name: "Living room",
  kind: "android",
  canPlay: true,
  volume: 0.4,
  active: true,
};

const session: PlaybackSession = {
  ...EMPTY_SESSION,
  revision: 3,
  activeDeviceId: livingRoom.deviceId,
  activeConnectionId: "there",
  state: {
    queue: startSharedQueue(
      { context: ALBUM, trackIds: ids },
      { index: 2 },
      { shuffle: false, resolve: () => [] },
    ).wire,
    playing: true,
    positionMs: 5_000,
    anchorAt: 1_000,
    repeat: "all",
    shuffled: false,
  },
};

const view = (): PlayerView =>
  playerView(
    { serverTime: 3_000, devices: [livingRoom], session },
    playerLibraryOf(libraryIndexOf(entities)),
  )!;

/** Creates a `PlayerState` backed by a library containing only the `held` tracks. */
function pagePlayer(held = tracks) {
  const byId = new Map(held.map((track) => [track.id, track]));
  return new PlayerState({
    error: null,
    library: {
      tracks: held,
      track: (id: string) => byId.get(id) ?? null,
      has: (id: string) => byId.has(id),
    },
    offline: { urlFor: () => undefined },
    device: deviceStub(),
  } as unknown as PlayerHost);
}

async function connect(player: PlayerState, open: (events: PlaybackConnectHandlers) => void) {
  const command = vi.fn(async () => null);
  await player.hub.connect(HERE, (events) => {
    const link: PlaybackLink = {
      connectionId: "here",
      serverNow: () => 3_000,
      start: () => open(events),
      command,
      reportState: vi.fn(),
      transfer: vi.fn(),
      updateDevice: vi.fn(),
      focus: vi.fn(),
      stop: vi.fn(),
    };
    return link;
  });
  return command;
}

const shown = (player: PlayerState) => ({
  current: player.current?.id,
  playing: player.playing,
  album: player.stateOf(ALBUM),
  position: player.position,
  repeat: player.repeat,
  target: player.hub.target,
  device: player.hub.remoteDevice?.name,
  volume: player.volume,
  next: player.upcoming.slice(0, 5).map(({ entryId, index }) => [entryId, index]),
  upcomingCount: player.upcomingCount,
  previous: player.queue[player.currentIndex - 1]?.track?.id,
});

it("omits the active device when the playback session is dormant", () => {
  const overview = {
    serverTime: 3_000,
    devices: [livingRoom],
  };
  const paused = {
    ...session,
    state: {
      ...session.state!,
      playing: false,
    },
  };
  const library = libraryIndexOf(entities);
  expect(
    playerView(
      {
        ...overview,
        session: paused,
      },
      playerLibraryOf(library),
    )?.device,
  ).toEqual(livingRoom);
  expect(
    playerView(
      {
        ...overview,
        session: {
          ...paused,
          dormant: true,
        },
      },
      playerLibraryOf(library),
    ),
  ).toMatchObject({
    device: null,
    current: {
      trackId: ids[2],
    },
  });
});

it("renders the same player state from SSR seed data as after connecting to the hub", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  // On a large library page, tracks are not in the page payload; they arrive with the player seed.
  const player = pagePlayer([]);
  player.seed({ ...view(), entities }, HERE);
  const before = shown(player);
  expect(before).toMatchObject({
    current: ids[2],
    playing: true,
    album: "playing",
    position: 7,
    target: "remote",
    device: "Living room",
    volume: 0.4,
    previous: ids[1],
  });

  const live = pagePlayer();
  live.seed(view(), HERE);
  expect(shown(live)).toEqual(before);
  await connect(live, (events) => {
    events.onConnection("connecting");
    expect(shown(live)).toEqual(before);
    events.onConnection("connected");
    events.onDevices([livingRoom]);
    events.onSession(session);
  });
  try {
    expect(shown(live)).toEqual(before);
    expect(live.upcoming).toHaveLength(before.upcomingCount);
  } finally {
    live.clear();
  }
});

it("queues user commands until the hub connects and replays them in order", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const player = pagePlayer();
  player.seed(view(), HERE);
  void player.playNext();
  player.cycleRepeat();
  player.setVolume(0.7);
  const command = await connect(player, (events) => {
    events.onConnection("connected");
    events.onDevices([livingRoom]);
    events.onSession(session);
  });
  try {
    await vi.waitFor(() => {
      expect(command.mock.calls).toEqual([
        [{ type: "next" }],
        [{ type: "setRepeat", repeat: "one" }],
        [{ type: "setVolume", deviceId: livingRoom.deviceId, volume: 0.7 }],
      ]);
    });
  } finally {
    player.clear();
  }
});

it("takes a page's own device for this one, and knows when nothing plays", () => {
  const player = pagePlayer();
  player.seed(view(), livingRoom.deviceId);
  expect(player.hub.target).toBe("local");
  expect(player.current?.id).toBe(ids[2]);
  expect(player.idle).toBe(false);

  const idle = pagePlayer();
  expect(idle.idle).toBe(false);
  idle.seed(undefined, HERE);
  expect(idle.idle).toBe(false);
  idle.seed(null, HERE);
  expect(idle.idle).toBe(true);
});

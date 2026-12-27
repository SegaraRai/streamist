import type { Track } from "@streamist/client/library";
import type { PlaybackMedia, RemotePlayback } from "@streamist/client/playback-backend";
import {
  EMPTY_SESSION,
  type Play,
  type PlaybackCommand,
  type PlaybackSession,
} from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import { expect, it, vi } from "vite-plus/test";

import { plainCell } from "../src/cell.ts";
import type { PlaybackConnectHandlers } from "../src/connect.ts";
import type { PlayerCoreHost, PlayerEnvironment } from "../src/environment.ts";
import { PlayerCore } from "../src/player-core.ts";
import { DEFAULT_PLAYBACK_SETTINGS } from "../src/settings.ts";

const DEVICE = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const address = (id: string) => `https://music.example/media/audio/${id}`;

class Backend extends EventTarget {
  kind = "native" as const;
  source: string | null = null;
  paused = true;
  positionSeconds = 0;
  next: string | null = null;
  setNext = vi.fn(async (media: PlaybackMedia | null) => {
    this.next = media?.source ?? null;
  });
  prefetch = vi.fn(async (_media: readonly PlaybackMedia[]) => {});
  async offerOutputs() {}
  forwardControls = vi.fn(async (_forward: boolean, _remote: RemotePlayback | null) => {});
  async setVolume() {}
  async updateMetadata() {}
  async load(media: PlaybackMedia, positionSeconds = 0) {
    this.source = media.source;
    this.positionSeconds = positionSeconds;
  }
  async play() {
    this.paused = false;
  }
  async pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  async seek(positionSeconds: number) {
    this.positionSeconds = positionSeconds;
  }
  async clear() {}
  async dispose() {}
}

/** Creates a headless `PlayerCore` without UI reactive effects. */
async function setup() {
  const ids = ["a", "b", "c", "d", "e"] as TrackId[];
  const tracks = ids.map(
    (id) =>
      ({
        id,
        title: id,
        artist: "",
        album: "",
        duration: 100,
        variants: [
          {
            id,
            mediaType: "audio/webm; codecs=opus",
            audioUrl: address(id),
            bitrateKbps: 192,
            byteSize: 1_000,
          },
        ],
      }) as unknown as Track,
  );
  const backend = new Backend();
  const plays: Play[] = [];
  let handlers!: PlaybackConnectHandlers;
  let session: PlaybackSession = {
    ...EMPTY_SESSION,
    revision: 1,
    activeDeviceId: DEVICE,
    activeConnectionId: "here",
  };
  const environment: PlayerEnvironment = {
    cell: plainCell,
    failed: () => {},
    deviceKind: "android",
    deviceId: () => DEVICE,
    isOnline: () => true,
    openBackend: async () => backend as never,
    silent: false,
    resolveSource: (source) => source,
    offlineUrl: () => undefined,
    readyArtwork: () => undefined,
    prefetchCount: () => 2,
    showInSystemControls: () => {},
    openLink: (_userId, given) => {
      handlers = given;
      return {
        connectionId: "here",
        serverNow: () => 1_000,
        start() {
          handlers.onConnection("connected");
          handlers.onSession(session);
          handlers.onActivate(session, null);
        },
        reportState(state) {
          session = {
            ...session,
            revision: session.revision + 1,
            state: { ...state, anchorAt: 1_000 },
          };
          handlers.onSession(session);
        },
        command: async () => null,
        stop() {},
        transfer() {},
        updateDevice() {},
        focus() {},
      };
    },
    loadPlayer: async () => null,
    savePlayer: async () => {},
    holdPlay: () => () => {},
    savePlay: async (_userId, play, open) => {
      if (!open) {
        plays.push(play);
      }
    },
    sendPlays: async () => {},
  };
  const player = new PlayerCore(
    {
      user: { id: "user" },
      library: {
        tracks,
        track: (id) => tracks.find((track) => track.id === id) ?? null,
        has: (id: string) => tracks.some((track) => track.id === id),
      },
      device: {
        values: DEFAULT_PLAYBACK_SETTINGS,
        deviceName: "Here",
        set() {},
        watch: () => () => {},
      },
      libraryChanged() {},
      jobsChanged() {},
    } satisfies PlayerCoreHost,
    environment,
  );
  await player.start();
  await player.connect();
  const command = async (sent: PlaybackCommand, current: string) => {
    handlers.onCommand(sent);
    await vi.waitFor(() => expect(player.current?.id).toBe(current));
    await vi.waitFor(() => expect(backend.source).toBe(address(current)));
    player.follow();
  };
  return { player, backend, ids, plays, command, handlers: () => handlers, session: () => session };
}

it("executes hub commands and syncs backend followers without reactive effects", async () => {
  const { player, backend, ids, command } = await setup();
  await command(
    {
      type: "playTracks",
      trackIds: ids,
      index: 0,
      context: null,
    },
    "a",
  );
  await vi.waitFor(() => expect(player.playing).toBe(true));
  player.follow();
  expect(backend.next).toBe(address("b"));
  const ahead = () => backend.prefetch.mock.lastCall?.[0].map(({ source }) => source);
  expect(ahead()).toEqual([address("b"), address("c")]);

  // Repeated `follow()` calls with no state changes must not invoke backend setters again.
  const told = backend.prefetch.mock.calls.length + backend.setNext.mock.calls.length;
  player.follow();
  player.follow();
  expect(backend.prefetch.mock.calls.length + backend.setNext.mock.calls.length).toBe(told);

  await command(
    {
      type: "next",
    },
    "b",
  );
  expect(ahead()).toEqual([address("c"), address("d")]);
  await command(
    {
      type: "enqueue",
      trackIds: ["e" as TrackId],
      next: true,
    },
    "b",
  );
  expect(backend.next).toBe(address("e"));
});

it("records play history and forwards controls when playback transfers away", async () => {
  const { player, backend, ids, plays, command, handlers, session } = await setup();
  await command(
    {
      type: "playTracks",
      trackIds: ids,
      index: 1,
      context: null,
    },
    "b",
  );
  await vi.waitFor(() => expect(player.playing).toBe(true));
  backend.positionSeconds = 1;
  backend.dispatchEvent(new Event("timeupdate"));
  expect(backend.forwardControls.mock.lastCall).toEqual([false, null]);

  handlers().onDeactivate();
  handlers().onSession({
    ...session(),
    revision: session().revision + 1,
    activeDeviceId: "0198ad68-0e00-7000-8000-00000000000f" as DeviceId,
    activeConnectionId: "elsewhere",
  });
  player.follow();
  await vi.waitFor(() => expect(backend.paused).toBe(true));
  expect(backend.forwardControls.mock.lastCall).toEqual([true, null]);
  expect(backend.prefetch.mock.lastCall?.[0]).toEqual([]);
  await vi.waitFor(() => expect(plays).toHaveLength(1));
  expect(plays[0]).toMatchObject({
    trackId: "b",
    endReason: "transfer",
    deviceKind: "android",
  });
});

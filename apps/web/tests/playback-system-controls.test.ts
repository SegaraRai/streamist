import type { Track } from "@streamist/client";
import type { PlaybackBackend } from "@streamist/client/playback-backend";
import { EMPTY_SESSION, startSharedQueue, type PlaybackSession } from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import type { PlaybackConnectHandlers } from "@streamist/player/connect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { PlayerState, type PlayerHost } from "#lib/playback/player/player-state.svelte.ts";

import { deviceStub } from "./device-stub.ts";

const HERE = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const ELSEWHERE = "0198ad68-0e00-7000-8000-00000000000f" as DeviceId;

/** Mock native audio backend where OS media controls arrive before reaching the page. */
class NativeAudio extends EventTarget {
  kind = "native" as const;
  paused = true;
  positionSeconds = 0;
  source = "";
  async setVolume() {}
  async setNext() {}
  async updateMetadata() {}
  async forwardControls() {}
  async offerOutputs() {}
  async prefetch() {}
  async load(media: { source: string }, positionSeconds = 0) {
    this.source = media.source;
    this.positionSeconds = positionSeconds;
  }
  async play() {
    this.paused = false;
  }
  async pause() {
    this.paused = true;
  }
  async seek(positionSeconds: number) {
    this.positionSeconds = positionSeconds;
  }
  async clear() {}
  say(name: string) {
    this.dispatchEvent(new Event(name));
  }
}

let audio: NativeAudio;

vi.mock("@streamist/client/playback", () => ({
  createPlaybackBackend: async () => audio as unknown as PlaybackBackend,
}));
vi.mock("#lib/api.ts", () => ({
  getTrackText: async () => ({}),
}));
vi.mock("@streamist/player/media", () => ({
  playbackMedia: (track: Track) => ({ source: `https://music.example/${track.id}` }),
}));

beforeEach(() => {
  audio = new NativeAudio();
  vi.stubGlobal("navigator", { onLine: true, userAgent: "Mozilla/5.0" });
  vi.stubGlobal("location", { href: "https://music.example/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Connects a `PlayerState` to a mock hub with `active` as the active device (or null). */
async function join(active: DeviceId | null, playing: boolean, positionMs = 0) {
  const ids = ["a", "b"] as TrackId[];
  const tracks = ids.map((id) => ({ id, duration: 200 }) as unknown as Track);
  const player = new PlayerState({
    client: { scope: {}, key: (key: string) => key },
    user: null,
    library: {
      tracks,
      track: (id: string) => tracks.find((track) => track.id === id) ?? null,
      has: (id: string) => tracks.some((track) => track.id === id),
    },
    offline: { urlFor: () => undefined },
    device: deviceStub(),
    error: null,
  } as unknown as PlayerHost);
  await player.start();
  const session: PlaybackSession = {
    ...EMPTY_SESSION,
    revision: 1,
    activeDeviceId: active,
    activeConnectionId: active && (active === HERE ? "here" : "elsewhere"),
    state: {
      queue: startSharedQueue(
        { context: null, trackIds: ids },
        { index: 0 },
        { shuffle: false, resolve: () => [] },
      ).wire,
      positionMs,
      playing,
      repeat: "off",
      shuffled: false,
      anchorAt: 1000,
    },
  };
  const command = vi.fn(async () => null);
  const reportState = vi.fn();
  const transfer = vi.fn();
  let handlers!: PlaybackConnectHandlers;
  await player.hub.connect(HERE, (given: PlaybackConnectHandlers) => ({
    connectionId: "here",
    serverNow: () => 1000,
    start() {
      handlers = given;
      handlers.onConnection("connected");
      handlers.onSession(session);
      if (active === HERE) {
        handlers.onActivate(session, null);
      }
    },
    command,
    reportState,
    transfer,
    updateDevice: vi.fn(),
    focus: vi.fn(),
    stop: vi.fn(),
  }));
  if (active === HERE) {
    await vi.waitFor(() => expect(reportState).toHaveBeenCalled());
    reportState.mockClear();
  }
  return {
    command,
    reportState,
    transfer,
    player,
    session,
    handlers,
  };
}

it.each([
  { event: "playrequest", playing: true, sent: ["pause"] },
  { event: "playrequest", playing: false, sent: ["play"] },
  { event: "pauserequest", playing: true, sent: ["pause"] },
  { event: "pauserequest", playing: false, sent: [] },
  { event: "nexttrack", playing: true, sent: ["next"] },
  { event: "previoustrack", playing: true, sent: ["previous"] },
])(
  "forwards $sent to the active remote device on $event (playing: $playing)",
  async ({ event, playing, sent }) => {
    const { command } = await join(ELSEWHERE, playing);
    audio.say(event);
    expect(command.mock.calls).toEqual(sent.map((type) => [{ type }]));
    expect(audio.paused).toBe(true);
  },
);

it("sends a play command to the hub when no device is active", async () => {
  const { command } = await join(null, false);
  audio.say("playrequest");
  expect(command.mock.calls).toEqual([[{ type: "play" }]]);
});

it("reports OS-initiated seeks immediately, even while paused", async () => {
  const { reportState } = await join(HERE, false);
  audio.positionSeconds = 120;
  audio.say("seeked");
  expect(reportState).toHaveBeenCalledOnce();
  expect(reportState.mock.calls[0]?.[0]).toMatchObject({ positionMs: 120_000, playing: false });
});

/** Simulates audio already resumed by a headset button before the app opened. */
function resume(track: string) {
  audio.source = `https://music.example/${track}`;
  audio.paused = false;
  audio.positionSeconds = 42;
}

it("claims playback for a track resumed by the OS before the app opened", async () => {
  resume("a");
  const { transfer, reportState, player, session, handlers } = await join(null, false, 10_000);
  expect(transfer).toHaveBeenCalledExactlyOnceWith(HERE, undefined, 1);
  expect(audio.paused).toBe(false);

  const active = {
    ...session,
    revision: 2,
    activeDeviceId: HERE,
    activeConnectionId: "here",
  };
  handlers.onSession(active);
  handlers.onActivate(active, null);
  await vi.waitFor(() => expect(reportState).toHaveBeenCalled());
  expect(reportState.mock.calls[0]?.[0]).toMatchObject({
    positionMs: 42_000,
    playing: true,
  });
  expect(player.playing).toBe(true);
  expect(audio.paused).toBe(false);
  expect(audio.positionSeconds).toBe(42);
});

it("retries claiming a resumed track when the session revision advances without a new owner", async () => {
  resume("a");
  const { transfer, session, handlers } = await join(null, false);
  handlers.onSession({
    ...session,
    revision: 2,
  });
  expect(transfer).toHaveBeenLastCalledWith(HERE, undefined, 2);
  expect(audio.paused).toBe(false);
});

it("pauses a resumed track when another device claims playback first", async () => {
  resume("a");
  const { player, session, handlers } = await join(null, false);
  handlers.onSession({
    ...session,
    revision: 2,
    activeDeviceId: ELSEWHERE,
    activeConnectionId: "elsewhere",
  });
  await vi.waitFor(() => expect(audio.paused).toBe(true));
  expect(player.hub.target).toBe("remote");
});

it.each([
  { what: "another device plays", active: ELSEWHERE, track: "a" },
  { what: "the account went on to another track", active: null, track: "b" },
])("stops a resumed track when $what", async ({ active, track }) => {
  resume(track);
  const { transfer } = await join(active, active !== null);
  expect(transfer).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(audio.paused).toBe(true));
});

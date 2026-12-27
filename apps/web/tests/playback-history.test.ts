import type { Track } from "@streamist/client";
import type { PlaybackBackend } from "@streamist/client/playback-backend";
import type { Play } from "@streamist/core/playback";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { PlayerState, type PlayerHost } from "#lib/playback/player/player-state.svelte.ts";

import { deviceStub } from "./device-stub.ts";

/** Mock browser audio backend that dispatches `play` and `pause` events when state changes. */
class FakeAudio extends EventTarget {
  kind = "browser" as const;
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
    if (media.source.endsWith("broken")) {
      throw new Error("Cannot be decoded");
    }
    this.source = media.source;
    this.positionSeconds = positionSeconds;
  }

  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
  }

  async pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }

  async seek(positionSeconds: number) {
    this.positionSeconds = positionSeconds;
  }

  async clear() {
    this.paused = true;
    this.source = "";
  }
}

let audio = new FakeAudio();
let saved: Play[] = [];

vi.mock("@streamist/client/playback", () => ({
  createPlaybackBackend: async () => audio as unknown as PlaybackBackend,
}));
vi.mock("#lib/api.ts", () => ({
  getTrackText: async () => ({}),
  deviceId: () => "0198ad68-0e00-7000-8000-00000000000d",
}));
vi.mock("@streamist/player/media", () => ({
  playbackMedia: (track: Track) => ({ source: `https://streamist.test/${track.id}` }),
}));
vi.mock("#lib/playback/player/persistence.ts", () => ({
  loadSavedPlayer: async () => null,
  savePlayerState: async () => {},
}));
vi.mock("#lib/playback/plays-outbox.ts", () => ({
  holdPlay: () => () => {},
  savePlay: async (_client: unknown, _userId: string, play: Play, open: boolean) => {
    if (!open) {
      saved.push(play);
    }
  },
  sendPlays: async () => {},
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup(ids: string[]) {
  vi.useFakeTimers();
  audio = new FakeAudio();
  saved = [];
  vi.stubGlobal("navigator", { onLine: false, userAgent: "Mozilla/5.0" });
  vi.stubGlobal("location", { href: "https://streamist.test/" });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  const tracks = ids.map(
    (id) =>
      ({ id, title: id, artist: "Artist", album: "Album", duration: 100 }) as unknown as Track,
  );
  const player = new PlayerState({
    client: { scope: "test", key: (key: string) => key },
    user: { id: "user" },
    library: {
      tracks,
      track: (id: string) => tracks.find((track) => track.id === id) ?? null,
      has: (id: string) => tracks.some((track) => track.id === id),
    },
    offline: { urlFor: () => undefined },
    device: deviceStub(),
    error: null,
    libraryChanged: () => {},
    jobsChanged: () => {},
  } as unknown as PlayerHost);
  await player.start();
  const listen = (seconds: number) => {
    vi.advanceTimersByTime(seconds * 1000);
    audio.positionSeconds += seconds;
    audio.dispatchEvent(new Event("timeupdate"));
  };
  const finish = async () => {
    listen(100 - audio.positionSeconds);
    audio.paused = true;
    audio.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(0);
  };
  const history = () =>
    saved.map((play) => [play.trackId, play.startReason, play.endReason, play.listenedMs]);
  return { player, tracks, listen, finish, history };
}

it("records startReason, endReason, and listenedMs for each played track", async () => {
  const { player, tracks, listen, finish, history } = await setup(["a", "b", "c", "d"]);
  await player.play(tracks[0]!, tracks);
  await finish();
  listen(10);
  await player.playNext();
  listen(2);
  await player.playPrevious();
  listen(1);
  await player.play(tracks[3]!, tracks);
  listen(30);
  player.seek(90);
  await vi.advanceTimersByTimeAsync(0);
  await player.toggle();
  await vi.advanceTimersByTimeAsync(60_000);
  await player.toggle();
  await finish();
  expect(history()).toEqual([
    ["a", "selected", "finished", 100_000],
    ["b", "auto", "next", 10_000],
    ["c", "next", "previous", 2_000],
    ["b", "previous", "replaced", 1_000],
    ["d", "selected", "finished", 40_000],
  ]);
  expect(new Set(saved.map(({ playId }) => playId)).size).toBe(5);
});

it("records each repeat-one loop and a restarted queue as separate play events", async () => {
  const { player, tracks, finish, listen, history } = await setup(["a"]);
  await player.play(tracks[0]!, tracks);
  const cycleRepeat = async () => {
    player.cycleRepeat();
    await vi.advanceTimersByTimeAsync(0);
  };
  await cycleRepeat();
  await cycleRepeat();
  expect(player.repeat).toBe("one");
  await finish();
  await cycleRepeat();
  await finish();
  // Queue finished and reset to paused at the first track.
  expect(player.playing).toBe(false);
  await player.toggle();
  listen(5);
  await player.finishHistory();
  expect(history()).toEqual([
    ["a", "selected", "finished", 100_000],
    ["a", "repeat", "finished", 100_000],
    ["a", "selected", "interrupted", 5_000],
  ]);
  expect(new Set(saved.map(({ playId }) => playId)).size).toBe(3);
});

it("omits tracks that fail to load from play history", async () => {
  const { player, tracks, listen, history } = await setup(["a", "broken", "c"]);
  await player.play(tracks[0]!, tracks);
  listen(3);
  await player.playNext();
  listen(4);
  await player.finishHistory();
  expect(history()).toEqual([
    ["a", "selected", "next", 3_000],
    ["c", "auto", "interrupted", 4_000],
  ]);
});

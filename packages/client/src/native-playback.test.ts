import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { NativePlaybackBackend, type NativePlayerHost } from "./native-playback.ts";
import type { PlaybackSnapshot } from "./playback-backend.ts";

const host = {
  listeners: new Map<string, (payload: never) => void>(),
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
};
const bridge: NativePlayerHost = {
  invoke: host.invoke as NativePlayerHost["invoke"],
  listen: async (name, listener) => {
    host.listeners.set(name, listener);
    return () => host.listeners.delete(name);
  },
};

const EVENTS = ["play", "pause", "timeupdate", "seeked", "playrequest", "pauserequest"] as const;

let state: PlaybackSnapshot;
let backend: NativePlaybackBackend;
let heard: string[];

/** Builds the next synthetic playback snapshot emitted by the native host. */
function change(changes: Partial<PlaybackSnapshot>): PlaybackSnapshot {
  state = {
    ...state,
    ...changes,
    sequence: state.sequence + 1,
  };
  return state;
}

const say = (name: string, payload?: unknown) => host.listeners.get(name)?.(payload as never);

beforeEach(async () => {
  vi.useFakeTimers();
  state = {
    source: "https://music.example/media/a",
    item: "a",
    positionSeconds: 10,
    durationSeconds: 200,
    volume: 1,
    playing: false,
    sequence: 1,
  };
  host.invoke.mockReset().mockImplementation(async () => state);
  backend = new NativePlaybackBackend({ account: "account", profile: null }, bridge);
  heard = [];
  for (const name of EVENTS) {
    backend.addEventListener(name, () => heard.push(name));
  }
  await backend.initialise();
});

afterEach(async () => {
  await backend.dispose();
  vi.useRealTimers();
});

it("applies system control events immediately without waiting for a poll", () => {
  say("playback://state", change({ playing: true }));
  expect(backend.paused).toBe(false);
  say("playback://seeked", change({ positionSeconds: 120 }));
  expect(backend.positionSeconds).toBe(120);
  say("playback://state", change({ playing: false }));
  expect(backend.paused).toBe(true);
  expect(heard).toEqual(["play", "timeupdate", "seeked", "pause"]);
});

it("ignores a snapshot that arrives after a newer one", () => {
  const playing = change({ playing: true });
  say("playback://state", change({ playing: false }));
  say("playback://state", playing);
  expect(backend.paused).toBe(true);
  expect(heard).toEqual([]);
});

it("starts with local control handling and enables forwarding when requested", async () => {
  expect(host.invoke).toHaveBeenCalledWith("playback_forward_controls", {
    forward: false,
    remote: null,
  });
  await backend.forwardControls(true, null);
  expect(host.invoke).toHaveBeenLastCalledWith("playback_forward_controls", {
    forward: true,
    remote: null,
  });
  say("playback://play");
  say("playback://pause");
  expect(heard).toEqual(["playrequest", "pauserequest"]);
});

it("forwards prefetch candidates with known byteSize and omits unknown sizes", async () => {
  const media = {
    title: "",
    artist: "",
    album: "",
    durationSeconds: 1,
  };
  await backend.prefetch([
    { ...media, source: "https://music.example/media/audio/b", byteSize: 10 },
    { ...media, source: "https://music.example/media/audio/c" },
  ]);
  expect(host.invoke).toHaveBeenLastCalledWith("playback_prefetch", {
    account: "account",
    profile: "owner",
    media: [{ source: "https://music.example/media/audio/b", byteSize: 10 }],
  });
});

it("polls position while playing and stops polling after playback becomes idle", async () => {
  const polls = () =>
    host.invoke.mock.calls.filter(([command]) => command === "playback_state").length;
  say("playback://state", change({ playing: true }));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(polls()).toBe(10);

  // Continue polling briefly after pause in case playback ended at the track boundary.
  say("playback://state", change({ playing: false }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(polls()).toBe(14);

  say("playback://state", change({ playing: true }));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(polls()).toBe(16);
});

it("exposes remote playback once active and emits incoming control requests", async () => {
  const remote = (playing: boolean) => ({
    item: "elsewhere-1",
    media: {
      source: "https://music.example/media/audio/a",
      title: "",
      artist: "",
      album: "",
      durationSeconds: 1,
    },
    positionMs: 0,
    anchorAt: 0,
    playing,
    deviceId: "desk",
    device: "Desk",
    kind: "windows",
    volume: 0.5,
  });
  const shown = () => (host.invoke.mock.lastCall?.[1] as { remote: unknown } | undefined)?.remote;
  await backend.forwardControls(true, remote(false));
  expect(shown()).toBeNull();
  await backend.forwardControls(true, remote(true));
  expect(shown()).toMatchObject({
    account: "account",
    device: "Desk",
    media: { item: "elsewhere-1" },
  });
  await backend.forwardControls(true, remote(false));
  expect(shown()).toMatchObject({ playing: false });
  await backend.forwardControls(false, null);
  await backend.forwardControls(true, remote(false));
  expect(shown()).toBeNull();

  const asked: [string, number][] = [];
  for (const name of ["seekrequest", "volumerequest", "transferrequest", "stoprequest"] as const) {
    backend.addEventListener(name, () => asked.push([name, backend.requested]));
  }
  say("playback://seek", 42);
  say("playback://volume", 0.3);
  say("playback://transfer");
  say("playback://stop");
  expect(asked).toEqual([
    ["seekrequest", 42],
    ["volumerequest", 0.3],
    ["transferrequest", 0.3],
    ["stoprequest", 0.3],
  ]);
});

it("lists remote output devices and shows a transfer target even when paused", async () => {
  const outputs = [{ id: "desk", name: "Desk", kind: "windows", volume: 0.5 }];
  await backend.offerOutputs(outputs);
  expect(host.invoke).toHaveBeenLastCalledWith("playback_offer_outputs", { outputs });

  let asked = 0;
  backend.addEventListener("transferrequest", () => asked++);
  say("playback://transfer", "desk");
  expect([asked, backend.requestedDevice]).toEqual([1, "desk"]);
  await backend.forwardControls(true, {
    item: "elsewhere-1",
    media: { source: "a", title: "", artist: "", album: "", durationSeconds: 1 },
    positionMs: 0,
    anchorAt: 0,
    playing: false,
    deviceId: "desk",
    device: "Desk",
    kind: "windows",
    volume: null,
  });
  expect((host.invoke.mock.lastCall?.[1] as { remote: unknown } | undefined)?.remote).toMatchObject(
    {
      deviceId: "desk",
    },
  );
});

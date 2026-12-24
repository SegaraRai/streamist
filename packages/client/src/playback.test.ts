import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { PlaybackSnapshot } from "./playback-backend.ts";
import { TauriPlaybackBackend } from "./playback.ts";

const host = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: host.invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: (event: { payload: unknown }) => void) => {
    host.listeners.set(name, listener);
    return () => host.listeners.delete(name);
  },
}));

const EVENTS = ["play", "pause", "timeupdate", "seeked", "playrequest", "pauserequest"] as const;

let state: PlaybackSnapshot;
let backend: TauriPlaybackBackend;
let heard: string[];

/** What the host says after something changed there. */
function change(changes: Partial<PlaybackSnapshot>): PlaybackSnapshot {
  state = {
    ...state,
    ...changes,
    sequence: state.sequence + 1,
  };
  return state;
}

const say = (name: string, payload?: unknown) => host.listeners.get(name)?.({ payload });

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
  backend = new TauriPlaybackBackend({ account: "account" } as never);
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

it("follows the system's controls without waiting for a poll", () => {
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

it("starts with controls that act here, and forwards them when told to", async () => {
  expect(host.invoke).toHaveBeenCalledWith("playback_forward_controls", {
    forward: false,
  });
  await backend.forwardControls(true);
  expect(host.invoke).toHaveBeenLastCalledWith("playback_forward_controls", {
    forward: true,
  });
  say("playback://play");
  say("playback://pause");
  expect(heard).toEqual(["playrequest", "pauserequest"]);
});

it("names the files to fetch ahead, unless their size is unknown", async () => {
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

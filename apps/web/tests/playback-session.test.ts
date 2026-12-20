import {
  EMPTY_SESSION,
  startSharedQueue,
  type DeviceId,
  type TrackId,
  type PlaybackSession,
} from "@streamist/core";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { PlaybackConnectHandlers, PlaybackLink } from "#lib/playback/playback-connect.ts";
import { PlayerState, type PlayerHost } from "#lib/playback/player-state.svelte.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

vi.mock("#lib/api.ts", () => ({
  getTrackText: async () => ({}),
}));

it("adopts the idle account queue, then controls the playing tab without claiming its audio", async () => {
  const trackId = "0198ad68-0e00-7000-8000-000000000001" as TrackId;
  const deviceId = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
  const track = {
    id: trackId,
    duration: 160,
  };
  vi.stubGlobal("navigator", {
    onLine: true,
  });
  const player = new PlayerState({
    library: {
      tracks: [track],
      track: () => track,
    },
  } as unknown as PlayerHost);
  const queue = startSharedQueue(
    { context: null, trackIds: [trackId] },
    { index: 0 },
    { shuffle: false, resolve: () => [] },
  ).wire;
  const idle: PlaybackSession = {
    ...EMPTY_SESSION,
    revision: 1,
    state: {
      queue,
      playing: false,
      repeat: "all",
      shuffled: false,
      positionMs: 12000,
      anchorAt: 1000,
    },
  };
  const command = vi.fn(async () => null);
  const reportState = vi.fn();
  let events!: PlaybackConnectHandlers;
  const link: PlaybackLink = {
    connectionId: "here",
    serverNow: () => 1000,
    start() {
      events.onConnection("connected");
      events.onSession(idle);
    },
    command,
    reportState,
    transfer: vi.fn(),
    updateDevice: vi.fn(),
    focus: vi.fn(),
    stop: vi.fn(),
  };
  await player.toggle();
  expect(command).not.toHaveBeenCalled();
  await player.hub.connect(deviceId, (handlers) => {
    events = handlers;
    return link;
  });
  try {
    expect(player.current?.id).toBe(trackId);
    expect(player.position).toBe(12);
    expect(player.repeat).toBe("all");
    expect(command).toHaveBeenLastCalledWith({ type: "play" });
    events.onSession({
      ...idle,
      revision: 2,
      activeConnectionId: "other",
      activeDeviceId: deviceId,
      state: {
        ...idle.state!,
        playing: true,
      },
    });
    expect(player.hub.target).toBe("tab");
    await player.play(player.current!);
    expect(command).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "playTracks",
      }),
    );
    await player.toggle();
    expect(command).toHaveBeenLastCalledWith({ type: "pause" });
    expect(reportState).not.toHaveBeenCalled();
    events.onSession({
      ...EMPTY_SESSION,
      revision: 3,
    });
    expect(player.current).toBeNull();
  } finally {
    player.clear();
  }
});

import { EMPTY_SESSION, startSharedQueue, type PlaybackSession } from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { PlayerState, type PlayerHost } from "#lib/playback/player/player-state.svelte.ts";

import { deviceStub } from "./device-stub.ts";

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
    device: deviceStub(),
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

it.each(["tab", "remote"])(
  "reflects repeat and shuffle edits from a %s on the audio owner and mirror",
  async (target) => {
    const device = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
    const ids = ["a", "b", "c", "d"] as TrackId[];
    const tracks = ids.map((id) => ({
      id,
      duration: 100,
    }));
    const host = {
      library: {
        tracks,
        track: (id: string) => tracks.find((t) => t.id === id),
        has: (id: string) => tracks.some((track) => track.id === id),
      },
      offline: {
        urlFor: () => undefined,
      },
      device: deviceStub(),
    } as unknown as PlayerHost;
    const owner = new PlayerState(host);
    const mirror = new PlayerState(host);
    let active!: PlaybackConnectHandlers;
    let remote!: PlaybackConnectHandlers;
    let session: PlaybackSession = {
      ...EMPTY_SESSION,
      activeDeviceId: device,
      activeConnectionId: "owner",
      revision: 1,
      state: {
        queue: startSharedQueue(
          { context: null, trackIds: ids },
          { index: 1 },
          { shuffle: false, resolve: () => [] },
        ).wire,
        positionMs: 5000,
        playing: false,
        repeat: "off",
        shuffled: false,
        anchorAt: 1000,
      },
    };
    const link = (id: string, handler: PlaybackConnectHandlers): PlaybackLink => ({
      connectionId: id,
      serverNow: () => 1000,
      start() {
        handler.onConnection("connected");
        handler.onSession(session);
        if (id === "owner") {
          handler.onActivate(session, null);
        }
      },
      command: async (command) => {
        active.onCommand(command);
        return null;
      },
      reportState(state) {
        session = {
          ...session,
          revision: session.revision + 1,
          state: { ...state, anchorAt: 1000 },
        };
        active.onSession(session);
        remote.onSession(session);
      },
      transfer: vi.fn(),
      updateDevice: vi.fn(),
      focus: vi.fn(),
      stop: vi.fn(),
    });
    try {
      await mirror.hub.connect(
        target === "tab" ? device : ("0198ad68-0e00-7000-8000-00000000000f" as DeviceId),
        (h) => {
          remote = h;
          return link("mirror", h);
        },
      );
      await owner.hub.connect(device, (h) => {
        active = h;
        return link("owner", h);
      });
      expect(mirror.hub.target).toBe(target);
      const order = (player: PlayerState) => player.upcoming.map((item) => item.track?.id);
      expect(order(mirror)).toEqual(["c", "d"]);
      mirror.presentation.cycleRepeat();
      await vi.waitFor(() => expect(order(mirror)).toEqual(["c", "d", "a"]));
      mirror.presentation.toggleShuffle();
      await vi.waitFor(() => expect(order(mirror).slice(0, 2)).toEqual(["d", "c"]));
      expect(order(owner)).toEqual(order(mirror));
      expect(owner.position).toBe(5);
      expect(owner.current?.id).toBe("b");
      mirror.presentation.toggleShuffle();
      await vi.waitFor(() => expect(order(mirror)).toEqual(["c", "d", "a"]));
    } finally {
      mirror.clear();
      owner.clear();
    }
  },
);

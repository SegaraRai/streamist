import type { PlaybackBackend } from "@streamist/client/playback";
import {
  EMPTY_SESSION,
  startSharedQueue,
  type DeviceId,
  type PlaybackSession,
  type TrackId,
} from "@streamist/core";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { PlaybackConnectHandlers, PlaybackLink } from "#lib/playback/playback-connect.ts";
import { PlayerState, type PlayerHost } from "#lib/playback/player/player-state.svelte.ts";
import type { Track } from "#lib/types.ts";

class FakeAudio extends EventTarget {
  kind = "browser" as const;
  paused = true;
  positionSeconds = 0;
  source = "";
  volume = 1;
  played: string[] = [];

  loadImpl: ((source: string) => Promise<void>) | null = null;

  playSpy = vi.fn(async () => {
    this.paused = false;
    this.played.push(this.source);
  });

  async setVolume(volume: number) {
    this.volume = volume;
  }

  async load(media: { source: string }, positionSeconds = 0) {
    this.source = media.source;
    this.positionSeconds = positionSeconds;
    if (this.loadImpl) {
      await this.loadImpl(media.source);
    }
  }

  async play() {
    await this.playSpy();
  }

  async pause() {
    this.paused = true;
  }

  async seek(positionSeconds: number) {
    this.positionSeconds = positionSeconds;
  }

  async clear() {
    this.paused = true;
    this.source = "";
  }

  async updateMetadata() {}
}

let activeAudio = new FakeAudio();

vi.mock("@streamist/client/playback", () => ({
  createPlaybackBackend: async () => activeAudio as unknown as PlaybackBackend,
}));

vi.mock("#lib/api.ts", () => ({
  getTrackText: async () => ({}),
}));

vi.mock("#lib/playback/playback-media.ts", () => ({
  playbackMedia: (track: Track) => ({ source: track.id }),
}));

vi.mock("#lib/settings/device-settings.ts", () => ({
  playbackQualityKey: "streamist:device:playback-quality",
  storedPlaybackQuality: () => "auto",
  storePlaybackQuality: () => {},
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup(index = 1) {
  activeAudio = new FakeAudio();
  vi.stubGlobal("navigator", { onLine: true, userAgent: "Mozilla/5.0" });
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
  });

  const ids = ["a", "b", "c", "d"] as TrackId[];
  const tracks = ids.map((id) => ({ id, duration: 100 }) as unknown as Track);
  const host = {
    client: {
      scope: "test",
      key: (k: string) => k,
    },
    user: null,
    library: {
      tracks,
      track: (id: string) => tracks.find((t) => t.id === id) ?? null,
    },
    offline: {
      urlFor: () => undefined,
    },
    error: null,
    libraryChanged: () => {},
    jobsChanged: () => {},
  } as unknown as PlayerHost;

  const owner = new PlayerState(host);
  const mirror = new PlayerState(host);
  await owner.start();

  const device = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
  const remoteDevice = "0198ad68-0e00-7000-8000-00000000000f" as DeviceId;
  let ownerHandlers!: PlaybackConnectHandlers;
  let mirrorHandlers!: PlaybackConnectHandlers;
  let session: PlaybackSession = {
    ...EMPTY_SESSION,
    activeDeviceId: device,
    activeConnectionId: "owner",
    revision: 1,
    state: {
      queue: startSharedQueue(
        { context: null, trackIds: ids },
        { index },
        { shuffle: false, resolve: () => [] },
      ).wire,
      positionMs: 0,
      playing: false,
      repeat: "off",
      shuffled: false,
      anchorAt: 1000,
    },
  };

  const reportStateSpy = vi.fn();
  const makeLink = (id: string, handlers: PlaybackConnectHandlers): PlaybackLink => ({
    connectionId: id,
    serverNow: () => 1000,
    start() {
      handlers.onConnection("connected");
      handlers.onSession(session);
      if (id === "owner") {
        handlers.onActivate(session, null);
      }
    },
    command: async (command) => {
      ownerHandlers.onCommand(command);
      return null;
    },
    reportState(state) {
      reportStateSpy(state);
      session = {
        ...session,
        revision: session.revision + 1,
        state: { ...state, anchorAt: 1000 },
      };
      ownerHandlers.onSession(session);
      mirrorHandlers.onSession(session);
    },
    transfer: vi.fn(),
    updateDevice: vi.fn(),
    focus: vi.fn(),
    stop: vi.fn(),
  });

  await mirror.hub.connect(remoteDevice, (handlers) => {
    mirrorHandlers = handlers;
    return makeLink("mirror", handlers);
  });
  await owner.hub.connect(device, (handlers) => {
    ownerHandlers = handlers;
    return makeLink("owner", handlers);
  });

  await vi.waitFor(() => {
    expect(owner.current?.id).toBe(ids[index]);
    expect(reportStateSpy).toHaveBeenCalled();
  });

  const order = (player: PlayerState = owner) => player.upcoming.map((item) => item.track.id);
  return {
    owner,
    mirror,
    tracks,
    audio: activeAudio,
    ownerHandlers,
    reportStateSpy,
    order,
    cleanup: () => {
      mirror.clear();
      owner.clear();
    },
  };
}

it("preserves upcoming entries during repeat one, loops naturally and skips manually", async () => {
  const { owner, mirror, audio, order, cleanup } = await setup();
  try {
    expect(order()).toEqual(["c", "d"]);

    owner.cycleRepeat();
    await vi.waitFor(() => expect(order()).toEqual(["c", "d", "a"]));
    expect(owner.repeat).toBe("all");

    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("one"));

    audio.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(audio.played).toEqual(["b"]));
    audio.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(audio.played).toEqual(["b", "b"]));
    expect(order(mirror)).toEqual(["c", "d", "a"]);

    await owner.playNext();
    await vi.waitFor(() => expect(audio.played.at(-1)).toBe("c"));
    expect(owner.repeat).toBe("all");
    expect(mirror.repeat).toBe("all");

    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("one"));
    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("off"));
    expect(order()).toEqual(["d"]);

    audio.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(audio.played.at(-1)).toBe("d"));
  } finally {
    cleanup();
  }
});

it("keeps user entries first and displays the shuffled order actually played on both devices", async () => {
  const { owner, mirror, tracks, audio, order, cleanup } = await setup();
  try {
    owner.enqueue([tracks[0]], true);
    await vi.waitFor(() => expect(order()).toEqual(["a", "c", "d"]));

    owner.toggleShuffle();
    await vi.waitFor(() => expect(order()).toEqual(["a", "d", "c"]));
    expect(order(mirror)).toEqual(order());

    owner.toggleShuffle();
    await vi.waitFor(() => expect(order()).toEqual(["a", "c", "d"]));

    owner.toggleShuffle();
    await vi.waitFor(() => expect(owner.shuffle).toBe(true));
    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("all"));

    for (let i = 0; i < 9; i++) {
      const next = order()[0];
      expect(next).toBeDefined();
      expect(order(mirror)).toEqual(order());
      const playedBefore = audio.played.length;
      await owner.playNext();
      await vi.waitFor(() => expect(audio.played.length).toBeGreaterThan(playedBefore));
      expect(audio.played.at(-1)).toBe(next);
      expect(mirror.current?.id).toBe(owner.current?.id);
    }
  } finally {
    cleanup();
  }
});

it("previews the next pass on the last track and allows selection across the wrap", async () => {
  const { owner, mirror, audio, order, cleanup } = await setup(3);
  try {
    expect(order()).toEqual([]);

    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("all"));
    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("one"));
    expect(order(mirror)).toEqual(["a", "b", "c"]);

    await mirror.skipTo(mirror.upcoming[1].entryId);
    await vi.waitFor(() => expect(audio.played).toEqual(["b"]));
    expect(mirror.repeat).toBe("all");
    expect(order()).toEqual(["c", "d", "a"]);
  } finally {
    cleanup();
  }
});

it("sends exactly one referenced command to the owner", async () => {
  vi.stubGlobal("navigator", {
    onLine: true,
    userAgent: "Mozilla/5.0",
  });
  const track = {
    id: "a",
    duration: 100,
  } as unknown as Track;
  const command = vi.fn(async () => null);
  const mirror = new PlayerState({
    library: { tracks: [track], track: () => track },
  } as unknown as PlayerHost);
  await mirror.hub.connect("0198ad68-0e00-7000-8000-00000000000f" as DeviceId, (handlers) => ({
    connectionId: "mirror",
    serverNow: () => 1000,
    start() {
      handlers.onConnection("connected");
      handlers.onSession(EMPTY_SESSION);
    },
    command,
    reportState: vi.fn(),
    transfer: vi.fn(),
    updateDevice: vi.fn(),
    focus: vi.fn(),
    stop: vi.fn(),
  }));
  try {
    await mirror.play(track, [track], {
      source: {
        kind: "library",
        id: null,
      },
    });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ type: "playContext" }));
  } finally {
    mirror.clear();
  }
});

it("cancels a pending audio load when the grant moves to another tab", async () => {
  const { audio, ownerHandlers, reportStateSpy, cleanup } = await setup();
  try {
    const pending = Promise.withResolvers<void>();
    audio.loadImpl = () => pending.promise;
    audio.playSpy.mockClear();
    reportStateSpy.mockClear();

    ownerHandlers.onCommand({
      type: "next",
    });
    await vi.waitFor(() => expect(audio.source).toBe("c"));
    ownerHandlers.onDeactivate();
    pending.resolve();
    await Promise.resolve();

    expect(audio.playSpy).not.toHaveBeenCalled();
    expect(reportStateSpy).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

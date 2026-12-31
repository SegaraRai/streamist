import type { Track } from "@streamist/client";
import type { PlaybackBackend } from "@streamist/client/playback-backend";
import { EMPTY_SESSION, startSharedQueue, type PlaybackSession } from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { PlayerState, type PlayerHost } from "#lib/playback/player/player-state.svelte.ts";
import type { DeviceSettings } from "#lib/settings/device-settings.ts";

import { deviceStub } from "./device-stub.ts";

/** Base URL prepended by the mock backend to resolved media sources. */
const MEDIA = "https://music.example/";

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
    this.played.push(this.source.slice(MEDIA.length));
  });

  async setVolume(volume: number) {
    this.volume = volume;
  }

  async load(media: { source: string }, positionSeconds = 0) {
    this.source = MEDIA + media.source;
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
    this.dispatchEvent(new Event("pause"));
  }

  async seek(positionSeconds: number) {
    this.positionSeconds = positionSeconds;
  }

  async clear() {
    this.paused = true;
    this.source = "";
  }

  next: string | null = null;

  async setNext(media: { source: string } | null) {
    this.next = media?.source ?? null;
  }

  /** Simulates a gapless transition into the preloaded next track. */
  advance() {
    this.source = MEDIA + this.next;
    this.next = null;
    this.positionSeconds = 0.2;
    this.dispatchEvent(new Event("advanced"));
  }

  async updateMetadata() {}
  async forwardControls() {}
  async offerOutputs() {}
  async prefetch() {}
}

let activeAudio = new FakeAudio();

vi.mock("@streamist/client/playback", () => ({
  createPlaybackBackend: async () => activeAudio as unknown as PlaybackBackend,
}));

vi.mock("#lib/api.ts", () => ({
  getTrackText: async () => ({}),
}));

vi.mock("@streamist/player/media", () => ({
  playbackMedia: (track: Track) => ({ source: track.id }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup(index = 1, settings: Partial<DeviceSettings> = {}) {
  activeAudio = new FakeAudio();
  vi.stubGlobal("navigator", { onLine: true, userAgent: "Mozilla/5.0" });
  vi.stubGlobal("location", { href: MEDIA });
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
  });

  const ids = ["a", "b", "c", "d"] as TrackId[];
  const tracks = ids.map((id) => ({ id, duration: 100 }) as unknown as Track);
  const deviceSettings = deviceStub();
  deviceSettings.values = { ...deviceSettings.values, ...settings };
  const library = {
    tracks,
    track: (id: string) => tracks.find((t) => t.id === id) ?? null,
    has: (id: string) => tracks.some((track) => track.id === id),
    trackIds: vi.fn(async (): Promise<{ id: string }[]> => []),
  };
  const host = {
    client: {
      scope: "test",
      key: (k: string) => k,
    },
    user: null,
    library,
    offline: {
      urlFor: () => undefined,
    },
    device: deviceSettings,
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

  const order = (player: PlayerState = owner) => player.upcoming.map((item) => item.track?.id);
  return {
    owner,
    mirror,
    tracks,
    library,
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
    owner.enqueue([tracks[0]!], true);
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

    await mirror.skipTo(mirror.upcoming[1]!.entryId);
    await vi.waitFor(() => expect(audio.played).toEqual(["b"]));
    expect(mirror.repeat).toBe("all");
    expect(order()).toEqual(["c", "d", "a"]);
  } finally {
    cleanup();
  }
});

it("goes back from the first track to the last, also by swiping late in the track", async () => {
  const { owner, mirror, audio, order, cleanup } = await setup(3);
  const neighbors = (player: PlayerState) => [
    player.neighbors.previous?.track?.id,
    player.neighbors.next?.track?.id,
  ];
  try {
    await owner.playNext();
    await vi.waitFor(() => expect(mirror.current?.id).toBe("a"));
    expect(neighbors(owner)).toEqual(["d", "b"]);
    expect(neighbors(mirror)).toEqual(["d", "b"]);

    await mirror.playPrevious();
    await vi.waitFor(() => expect(audio.played).toEqual(["d"]));
    await vi.waitFor(() => expect(mirror.current?.id).toBe("d"));
    expect(order(mirror)).toEqual([]);

    await owner.skipTo(owner.playQueue.entries[0]!.id);
    await vi.waitFor(() => expect(audio.played).toEqual(["d", "a"]));
    // The queue starts at "a" without having wrapped.
    expect(neighbors(owner)).toEqual([undefined, "b"]);
    owner.cycleRepeat();
    await vi.waitFor(() => expect(owner.repeat).toBe("all"));
    expect(neighbors(owner)).toEqual(["d", "b"]);

    owner.seek(50);
    await vi.waitFor(() => expect(audio.positionSeconds).toBe(50));
    await owner.playPrevious();
    await vi.waitFor(() => expect(audio.positionSeconds).toBe(0));
    expect(owner.current?.id).toBe("a");
    owner.seek(50);
    await vi.waitFor(() => expect(audio.positionSeconds).toBe(50));
    await owner.playPrevious({ restart: false });
    await vi.waitFor(() => expect(audio.played).toEqual(["d", "a", "d"]));
  } finally {
    cleanup();
  }
});

it("plays, pauses and resumes the source that the queue was started from", async () => {
  const { owner, mirror, tracks, audio, cleanup } = await setup();
  const album = { kind: "album", id: "album" } as const;
  const other = { kind: "album", id: "other" } as const;
  const list = vi.fn(async () => tracks.slice(1));
  try {
    expect(owner.stateOf(album)).toBe("other");
    await owner.toggleListed(album, list);
    await vi.waitFor(() => expect(audio.played).toEqual(["b"]));
    await vi.waitFor(() => expect(mirror.stateOf(album)).toBe("playing"));
    expect(owner.stateOf(album)).toBe("playing");
    expect(owner.stateOf(other)).toBe("other");
    expect(owner.stateOf({ kind: "playlist", id: "album" })).toBe("other");

    // A track that the user queued plays in between, and the album goes on after it.
    owner.enqueue([tracks[0]!], true);
    await owner.playNext();
    await vi.waitFor(() => expect(audio.played).toEqual(["b", "a"]));
    expect(owner.stateOf(album)).toBe("playing");

    await mirror.toggleListed(album, list);
    await vi.waitFor(() => expect(mirror.stateOf(album)).toBe("paused"));
    expect(audio.paused).toBe(true);
    await owner.toggleListed(album, list);
    await vi.waitFor(() => expect(owner.stateOf(album)).toBe("playing"));
    expect(owner.current?.id).toBe("a");
    expect(list).toHaveBeenCalledTimes(1);

    await owner.toggleListed(other, tracks.slice(2));
    await vi.waitFor(() => expect(owner.current?.id).toBe("c"));
    expect(owner.stateOf(album)).toBe("other");
    expect(owner.stateOf(other)).toBe("playing");
  } finally {
    cleanup();
  }
});

it("plays a track within its album, and alone when it has none", async () => {
  const { owner, tracks, audio, library, order, cleanup } = await setup();
  try {
    const track = { ...tracks[2]!, albumId: "album" };
    library.trackIds.mockResolvedValue([{ id: "a" }, { id: "c" }, { id: "d" }]);
    await owner.toggleInAlbum(track);
    expect(library.trackIds).toHaveBeenCalledExactlyOnceWith({ of: "album", id: "album" });
    expect(audio.played).toEqual(["c"]);
    expect(owner.playQueue.context).toEqual({ kind: "album", id: "album" });
    expect(owner.playQueue.entries.map(({ trackId }) => trackId)).toEqual(["a", "c", "d"]);
    expect(order()).toEqual(["d"]);

    // The current track pauses without starting the album again.
    await owner.toggleInAlbum(track);
    expect(audio.paused).toBe(true);
    expect(library.trackIds).toHaveBeenCalledTimes(1);

    await owner.toggleInAlbum(tracks[1]!);
    expect(audio.played.at(-1)).toBe("b");
    expect(owner.playQueue.context).toEqual({ kind: "tracks", id: null });
    expect(order()).toEqual([]);
    expect(library.trackIds).toHaveBeenCalledTimes(1);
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
    device: deviceStub(),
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
    await vi.waitFor(() => expect(audio.source).toBe(`${MEDIA}c`));
    ownerHandlers.onDeactivate();
    pending.resolve();
    await Promise.resolve();

    expect(audio.playSpy).not.toHaveBeenCalled();
    expect(reportStateSpy).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("preloads the next track for gapless playback and advances without reloading", async () => {
  const { owner, mirror, tracks, audio, order, cleanup } = await setup();
  try {
    owner.enqueue([tracks[3]!, tracks[0]!], true);
    await owner.playNext();
    await vi.waitFor(() => expect(audio.next).toBe("a"));

    audio.playSpy.mockClear();
    owner.seek(100);
    await vi.waitFor(() => expect(audio.positionSeconds).toBe(100));
    audio.advance();
    await vi.waitFor(() => expect(owner.current?.id).toBe("a"));
    expect(owner.position).toBe(0.2);
    expect(owner.playing).toBe(true);
    expect(audio.playSpy).not.toHaveBeenCalled();
    expect(mirror.current?.id).toBe("a");
    expect(order()).toEqual(["c", "d"]);
    await vi.waitFor(() => expect(audio.next).toBe("c"));
  } finally {
    cleanup();
  }
});

it("preloads null at queue end, track 0 on repeat-all, and the current track on repeat-one", async () => {
  const { owner, audio, cleanup } = await setup(3);
  try {
    expect(audio.next).toBeNull();

    owner.cycleRepeat();
    await owner.toggle();
    audio.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(owner.current?.id).toBe("a"));
    await owner.playPrevious();
    await owner.skipTo(owner.playQueue.entries[3]!.id);
    await vi.waitFor(() => expect(audio.next).toBe("a"));

    owner.cycleRepeat();
    audio.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(audio.next).toBe("d"));
    expect(owner.current?.id).toBe("d");

    audio.playSpy.mockClear();
    owner.seek(100);
    await vi.waitFor(() => expect(audio.positionSeconds).toBe(100));
    audio.advance();
    await vi.waitFor(() => expect(audio.next).toBe("d"));
    expect(owner.current?.id).toBe("d");
    expect(owner.repeat).toBe("one");
    expect(audio.playSpy).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("does not double-skip when playNext races with a gapless track advance", async () => {
  const { owner, audio, cleanup } = await setup();
  try {
    await owner.toggle();
    await vi.waitFor(() => expect(audio.next).toBe("c"));
    const skipped = owner.playNext();
    audio.advance();
    await skipped;
    await vi.waitFor(() => expect(audio.next).toBe("d"));
    expect(owner.current?.id).toBe("c");
  } finally {
    cleanup();
  }
});

it("does not preload the next track when gapless playback is off, loading on ended instead", async () => {
  const { owner, audio, cleanup } = await setup(1, { gapless: false });
  try {
    await owner.toggle();
    expect(audio.next).toBeNull();
    audio.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(audio.played.at(-1)).toBe("c"));
    expect(audio.next).toBeNull();
  } finally {
    cleanup();
  }
});

it("prefetches upcoming tracks even when gapless playback is disabled", async () => {
  const { owner, ownerHandlers, cleanup } = await setup(0, { gapless: false });
  const coming = () => owner.coming?.map(({ source }) => source) ?? null;
  try {
    // Do not prefetch while paused before playback starts (e.g. initial app load).
    expect(coming()).toBeNull();
    await owner.toggle();
    await vi.waitFor(() => expect(coming()).toEqual(["b", "c", "d"]));
    await owner.playNext();
    await vi.waitFor(() => expect(coming()).toEqual(["c", "d"]));

    owner.cycleRepeat();
    await vi.waitFor(() => expect(coming()).toEqual(["c", "d", "a"]));
    owner.cycleRepeat();
    await vi.waitFor(() => expect(coming()).toEqual([]));

    // Stop prefetching when another device becomes the active player.
    ownerHandlers.onDeactivate();
    ownerHandlers.onSession({
      ...owner.hub.session!,
      activeConnectionId: "mirror",
    });
    expect(coming()).toEqual([]);
  } finally {
    cleanup();
  }
});

import type { ApiTransport } from "@streamist/client/api-transport";
import type { PlaybackSnapshot } from "@streamist/client/playback-backend";
import {
  EMPTY_SESSION,
  type DeviceId,
  type PlaybackCommand,
  type PlaybackSession,
  type PlaybackState,
  type TrackId,
} from "@streamist/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { HostLink } from "#lib/playback/host/host-link.ts";
import type {
  HostMessage,
  HostSettings,
  OpenMessage,
  PageMessage,
} from "#lib/playback/host/protocol.ts";
import type { HostBridge, HostEvent } from "#lib/playback/host/runtime/bridge.ts";
import { HostSession } from "#lib/playback/host/runtime/host-session.ts";
import type { PlaybackConnectHandlers } from "#lib/playback/playback-connect.ts";

const DEVICE = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const OTHER = "0198ad68-0e00-7000-8000-00000000000e" as DeviceId;
const TRACKS = ["a", "b", "c", "d"].map(
  (letter) => `0198ad68-0e00-7000-8000-00000000000${letter}` as TrackId,
);
const [, B, C] = TRACKS as [TrackId, TrackId, TrackId];
const SETTINGS: HostSettings = {
  playbackQuality: "auto",
  normalization: "off",
  gapless: true,
  volume: 0.5,
  deviceName: "Here",
};
const address = (id: string) => `https://music.example/media/audio/${id}`;

/** The native player, as far as its commands and snapshots go. */
class NativePlayer {
  snapshot: PlaybackSnapshot = {
    source: null,
    item: null,
    positionSeconds: 0,
    durationSeconds: 100,
    volume: 1,
    playing: false,
    sequence: 0,
  };
  log: string[] = [];
  next: { source: string; item: string } | null = null;

  invoke = async (command: string, args: Record<string, unknown>): Promise<unknown> => {
    const media = args["media"] as { source: string; item: string; artwork?: string } | undefined;
    const change: Partial<PlaybackSnapshot> = {};
    switch (command) {
      case "playback_load":
        Object.assign(change, {
          source: media?.source,
          item: media?.item,
          positionSeconds: args["positionSeconds"],
          playing: false,
        });
        this.log.push(`load ${String(args["account"])} ${media?.source.slice(-1)}`);
        break;
      case "playback_set_next":
        this.next = (args["next"] as { media: NativePlayer["next"] } | null)?.media ?? null;
        break;
      case "playback_play":
        change.playing = true;
        this.log.push("play");
        break;
      case "playback_pause":
        change.playing = false;
        this.log.push("pause");
        break;
      case "playback_seek":
        change.positionSeconds = args["positionSeconds"] as number;
        break;
      case "playback_set_volume":
        change.volume = args["volume"] as number;
        break;
      case "playback_clear":
        Object.assign(change, { source: null, item: null, playing: false });
        this.log.push("clear");
        break;
      case "playback_end":
        this.log.push("end");
        break;
      case "playback_update_metadata":
        this.log.push(`metadata ${media?.artwork ?? "-"}`);
        break;
      default:
        break;
    }
    this.snapshot = { ...this.snapshot, ...change, sequence: this.snapshot.sequence + 1 };
    return this.snapshot;
  };
}

/** An account's hub with this device and another one. */
class Hub {
  handlers!: PlaybackConnectHandlers;
  session: PlaybackSession = { ...EMPTY_SESSION, revision: 1 };
  connectionId: string | null = null;
  log: string[] = [];
  reachable = true;

  open(handlers: PlaybackConnectHandlers) {
    this.handlers = handlers;
    const connectionId = () => this.connectionId;
    return {
      get connectionId() {
        return connectionId();
      },
      serverNow: () => Date.now() + 60_000,
      start: () => {
        handlers.onConnection("connecting");
        if (this.reachable) {
          this.connect();
        } else {
          handlers.onConnection("disconnected");
        }
      },
      stop: () => {
        this.log.push("left");
        this.connectionId = null;
        handlers.onConnection("disconnected");
      },
      reportState: (state: PlaybackState) => {
        this.log.push(`${state.playing ? "playing" : "paused"} ${state.queue ? "" : "-"}`.trim());
        this.update({ state: { ...state, anchorAt: Date.now() + 60_000 } });
      },
      command: async (command: PlaybackCommand) => {
        if (!this.session.activeConnectionId) {
          this.update({ activeDeviceId: DEVICE, activeConnectionId: "real", generation: 1 });
          handlers.onActivate(this.session, command);
        } else if (this.session.activeConnectionId === "real") {
          handlers.onCommand(command);
        } else {
          this.log.push(`remote ${command.type}`);
        }
        return null;
      },
      transfer: (deviceId: DeviceId) => {
        this.log.push(`transfer ${deviceId === DEVICE ? "here" : "there"}`);
      },
      updateDevice: () => {},
      focus: () => {},
    };
  }

  connect() {
    this.connectionId = "real";
    this.handlers.onConnection("connected");
    this.handlers.onDevices([]);
    this.handlers.onSession(this.session);
  }

  update(change: Partial<PlaybackSession>) {
    this.session = { ...this.session, ...change, revision: this.session.revision + 1 };
    this.handlers.onSession(this.session);
  }
}

const libraryLines = JSON.stringify({
  tracks: TRACKS.map((id, index) => [id, "album", 1, index + 1, null, [["artist", "primary"]]]),
  albums: { album: ["artist"] },
});

const entities = (id: string) =>
  JSON.stringify([
    {
      entityType: "track",
      id,
      albumId: "album",
      title: `Track ${id}`,
      durationMs: 100_000,
      credits: [],
      analysis: {},
      variants: [
        {
          path: address(id),
          format: "opus",
          purpose: "stream",
          mediaType: "audio/webm; codecs=opus",
          bitrateKbps: 192,
          byteSize: 1_000,
        },
      ],
    },
  ]);

/** The app's host with one page, joined as Tauri joins them. */
function app() {
  const player = new NativePlayer();
  const hubs: Record<string, Hub> = {
    one: new Hub(),
    two: new Hub(),
  };
  const plays = new Map<
    string,
    {
      account: string;
      json: string;
      open: boolean;
    }
  >();
  const saved = new Map<string, string>();
  const sent: string[] = [];
  const messages: HostMessage[] = [];
  const opened: {
    message: string | null;
    plays: boolean;
  } = {
    message: null,
    plays: true,
  };
  let library: string | null = libraryLines;
  let page: ((message: HostMessage) => void) | null = null;
  const bridge: HostBridge = {
    invoke: player.invoke,
    publish: (json) => {
      const message = JSON.parse(json) as HostMessage;
      messages.push(message);
      page?.(message);
      return page !== null;
    },
    playsWhenClosed: () => opened.plays,
    libraryRevision: () => (library ? 7 : null),
    loadOpening: () => opened.message,
    saveOpening: (_account, _profile, message) => {
      opened.message = message;
    },
    forgetOpening: () => {
      opened.message = null;
    },
    libraryLines: () => library,
    trackEntities: (_account, _profile, id) =>
      library && TRACKS.includes(id as TrackId) ? entities(id) : "[]",
    savedTrack: () => null,
    loadPlayer: (account) => saved.get(account) ?? null,
    savePlayer: (account, _profile, json) => void saved.set(account, json),
    savePlay: (account, _profile, id, json, open) => void plays.set(id, { account, json, open }),
    waitingPlays: (account) =>
      `[${[...plays.values()]
        .filter((play) => play.account === account && !play.open)
        .map(({ json }) => json)
        .join()}]`,
    removePlays: (_account, _profile, ids) => {
      for (const id of ids) {
        plays.delete(id);
      }
    },
  };
  const begin = () =>
    new HostSession(bridge, {
      api: ({ account }) =>
        ({
          request: async (path: string) => {
            sent.push(`${account} ${path}`);
            return new Response();
          },
        }) as unknown as ApiTransport,
      connect: (_api, handlers) => {
        const account = accounts.at(-1) as string;
        return hubs[account]?.open(handlers) as never;
      },
    });
  let host = begin();
  const accounts: string[] = [];
  const send = (message: PageMessage) => {
    if (message.type === "open") {
      accounts.push(message.account);
    }
    host.receive({ from: "page", message });
  };
  const opening = (account: string): OpenMessage => ({
    type: "open",
    account,
    profile: "owner",
    user: { id: `user-${account}` },
    deviceId: DEVICE,
    deviceKind: "windows",
    settings: SETTINGS,
    network: { online: true, prefetch: 1 },
  });

  /** Opens a page, with what it hears of the player. */
  const openPage = (account: string) => {
    const handlers = {
      onConnection: vi.fn(),
      onDevices: vi.fn(),
      onSession: vi.fn<(session: PlaybackSession) => void>(),
      onLibrary: vi.fn(),
      onJobs: vi.fn(),
    };
    const volume = vi.fn();
    const link = new HostLink(
      {
        send: async (message) => send(JSON.parse(JSON.stringify(message)) as PageMessage),
        listen: async (handler) => {
          page = handler;
          return () => {
            page = null;
          };
        },
      },
      {
        handlers: handlers as unknown as PlaybackConnectHandlers,
        opening: () => opening(account),
        onVolume: volume,
        onFailure: () => {},
      },
      () => () => {},
    );
    link.start();
    return {
      link,
      handlers,
      volume,
      session: () => handlers.onSession.mock.lastCall?.[0] as PlaybackSession,
      state: () => handlers.onSession.mock.lastCall?.[0].state,
    };
  };
  return {
    receive: (event: HostEvent) => host.receive(event),
    player,
    hubs: hubs as { one: Hub; two: Hub },
    plays,
    saved,
    sent,
    messages,
    openPage,
    /** The app starts anew, without its window: the player may sound already. */
    restart: () => {
      page = null;
      host = begin();
      return host;
    },
    opened,
    setLibrary: (lines: string | null) => {
      library = lines;
    },
  };
}

const play: PlaybackCommand = { type: "playTracks", trackIds: TRACKS, index: 0, context: null };
const settle = (millis = 20) => vi.advanceTimersByTimeAsync(millis);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("plays in the host what a page asks for, and tells the page", async () => {
  const { player, hubs, openPage } = app();
  const page = openPage("one");
  await settle();
  expect(page.handlers.onConnection).toHaveBeenLastCalledWith("connected", "connected");

  void page.link.command(play);
  await settle();

  expect(player.log.slice(-2)).toEqual(["load one a", "play"]);
  expect(hubs.one.log.at(-1)).toBe("playing");
  expect(page.session().activeConnectionId).toBe(page.link.hostConnectionId);
  expect(page.state()).toMatchObject({ playing: true, queue: { context: null } });
  // What follows without a gap is reserved, although nothing runs effects here.
  expect(player.next?.source).toBe(address(B));

  void page.link.command({ type: "next" });
  await settle();
  expect(player.log.slice(-2)).toEqual(["load one b", "play"]);
  void page.link.command({ type: "pause" });
  await settle();
  expect(page.state()?.playing).toBe(false);
  expect(player.snapshot.playing).toBe(false);
});

it("tells times on the clock of this device, and corrects a position that drifts", async () => {
  const { player, openPage } = app();
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle(600);
  const calls = page.handlers.onSession.mock.calls.length;

  // The position goes with the clock: nothing to tell.
  for (let seconds = 0.5; seconds <= 3; seconds += 0.5) {
    player.snapshot = {
      ...player.snapshot,
      positionSeconds: seconds,
      sequence: player.snapshot.sequence + 1,
    };
    await settle(500);
  }
  expect(page.handlers.onSession.mock.calls.length - calls).toBeLessThanOrEqual(2);

  // It stalls: the page would run ahead.
  await settle(3_000);
  const state = page.state();
  expect(
    Math.abs((state?.positionMs ?? 0) + Date.now() - (state?.anchorAt ?? 0) - 3_000),
  ).toBeLessThan(1_100);
});

it("plays on while another page opens, and gives it all there is", async () => {
  const { player, openPage } = app();
  const first = openPage("one");
  await settle();
  void first.link.command(play);
  await settle();
  const log = [...player.log];

  const second = openPage("one");
  await settle();

  expect(player.log).toEqual(log);
  expect(player.snapshot.playing).toBe(true);
  expect(second.state()?.playing).toBe(true);
  expect(second.state()?.queue).toEqual(first.state()?.queue);
});

it("stops for another account, after telling the hub of the first that it is paused", async () => {
  const { player, hubs, plays, sent, saved, openPage } = app();
  hubs.two.session = {
    ...EMPTY_SESSION,
    revision: 3,
    activeDeviceId: OTHER,
    activeConnectionId: "there",
    state: {
      queue: { context: null, order: { kind: "listed" } } as never,
      positionMs: 5_000,
      anchorAt: Date.now() + 60_000,
      playing: true,
      repeat: "off",
      shuffled: false,
    },
  };
  const first = openPage("one");
  await settle();
  void first.link.command(play);
  await settle();
  for (const positionSeconds of [0.5, 1]) {
    player.snapshot = {
      ...player.snapshot,
      positionSeconds,
      sequence: player.snapshot.sequence + 1,
    };
    await settle(500);
  }

  const second = openPage("two");
  await settle();

  expect(player.log.slice(-2)).toEqual(["pause", "clear"]);
  expect(hubs.one.log.slice(-2)).toEqual(["paused", "left"]);
  expect(JSON.parse(saved.get("one") ?? "null")).toMatchObject({ position: 1, volume: 0.5 });
  // The history went as the account that played it.
  expect(sent).toContain("one /plays");
  expect(sent).not.toContain("two /plays");
  expect(plays.size).toBe(0);
  // The other account's device plays on, and this one shows it.
  expect(second.session().activeConnectionId).toBe("there");
  const state = second.state();
  expect(state?.playing).toBe(true);
  expect(Math.abs((state?.anchorAt ?? 0) - Date.now())).toBeLessThan(2_000);

  void second.link.command({ type: "pause" });
  await settle();
  expect(hubs.two.log).toEqual(["remote pause"]);
  expect(player.snapshot.playing).toBe(false);
});

it("plays what this device had last while the hub cannot be reached", async () => {
  const { player, hubs, openPage } = app();
  const first = openPage("one");
  await settle();
  void first.link.command(play);
  await settle();
  void first.link.command({ type: "next" });
  await settle();
  openPage("two");
  await settle();

  hubs.one.reachable = false;
  const again = openPage("one");
  await settle();

  expect(again.handlers.onConnection).toHaveBeenLastCalledWith("connected", "disconnected");
  expect(again.state()).toMatchObject({ playing: false, queue: first.state()?.queue });
  void again.link.command({ type: "play" });
  await settle();
  expect(player.snapshot).toMatchObject({ source: address(B), playing: true });
  expect(again.state()?.playing).toBe(true);
});

it("waits for a library that the host is still reading", async () => {
  const { receive, player, openPage, setLibrary } = app();
  setLibrary(null);
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle(1_000);
  expect(player.log).toEqual([]);

  setLibrary(libraryLines);
  receive({ from: "library", account: "one", profile: "owner" });
  await settle();
  expect(player.log).toEqual(["load one a", "play"]);
});

it("takes the volume from the slider at once, and tells the page of another device's", async () => {
  const { player, hubs, openPage } = app();
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle();

  page.link.setVolume(0.3);
  await settle();
  expect(player.snapshot.volume).toBe(0.3);
  await settle(400);
  expect(page.volume).not.toHaveBeenCalled();

  hubs.one.handlers.onCommand({ type: "setVolume", deviceId: DEVICE, volume: 0.8 });
  await settle(400);
  expect(player.snapshot.volume).toBe(0.8);
  expect(page.volume).toHaveBeenCalledExactlyOnceWith(0.8);
});

it("ends and sends the history before the user signs out, and then stops", async () => {
  const { player, plays, sent, openPage } = app();
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle();
  player.snapshot = {
    ...player.snapshot,
    positionSeconds: 0.5,
    sequence: player.snapshot.sequence + 1,
  };
  await settle(500);

  const done = vi.fn();
  void page.link.sendHistory(true).then(done);
  await settle();
  expect(done).toHaveBeenCalled();
  expect(sent).toEqual(["one /plays"]);
  expect(plays.size).toBe(0);

  page.link.stop();
  await settle();
  expect(player.log.slice(-2)).toEqual(["pause", "clear"]);
});

it("shows that the music goes on when the hub is lost", async () => {
  const { player, hubs, openPage } = app();
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle();
  const log = [...player.log];

  hubs.one.connectionId = null;
  hubs.one.handlers.onConnection("disconnected");
  await settle();

  expect(player.log).toEqual(log);
  expect(page.handlers.onConnection).toHaveBeenLastCalledWith("connected", "disconnected");
  expect(page.state()?.playing).toBe(true);
  void page.link.command({
    type: "next",
  });
  await settle();
  expect(player.snapshot).toMatchObject({
    source: address(B),
    playing: true,
  });
});

describe("without a page", () => {
  /** The app plays the second track, and then its process ends while the music is paused. */
  async function ended() {
    const parts = app();
    const page = parts.openPage("one");
    await settle();
    void page.link.command(play);
    await settle();
    void page.link.command({ type: "next" });
    await settle();
    page.link.setVolume(0.4);
    await settle(400);
    const { hubs, player } = parts;
    hubs.one.connectionId = null;
    hubs.one.log = [];
    player.log = [];
    return parts;
  }

  it("goes on with what a headset resumed, and tells the hub", async () => {
    const { player, hubs, plays, restart } = await ended();
    hubs.one.session = { ...hubs.one.session, activeDeviceId: null, activeConnectionId: null };
    // The service played it by itself, under a name that nobody here gave it.
    player.snapshot = { ...player.snapshot, item: "saved", positionSeconds: 30, playing: true };

    const host = restart();
    host.receive({ from: "resume" });
    await settle();

    expect(player.log).not.toContain("load one b");
    expect(player.snapshot.playing).toBe(true);
    expect(player.next?.source).toBe(address(C));
    expect(hubs.one.log).toContain("transfer here");

    // The next one follows by itself, as with a page.
    hubs.one.update({ activeDeviceId: DEVICE, activeConnectionId: "real", generation: 5 });
    hubs.one.handlers.onActivate(hubs.one.session, null);
    await settle();
    expect(hubs.one.log.at(-1)).toBe("playing");
    player.snapshot = {
      ...player.snapshot,
      item: player.next?.item ?? null,
      source: player.next?.source ?? null,
      positionSeconds: 0.1,
      sequence: player.snapshot.sequence + 1,
    };
    await settle(600);
    expect(hubs.one.session.state?.queue.currentTrackId).toBe(C);
    expect([...plays.values()].some(({ open }) => open) || plays.size === 0).toBe(true);
  });

  it("stops what a headset resumed if another device plays", async () => {
    const { player, hubs, restart } = await ended();
    hubs.one.session = {
      ...hubs.one.session,
      activeDeviceId: OTHER,
      activeConnectionId: "there",
    };
    player.snapshot = { ...player.snapshot, item: "saved", positionSeconds: 30, playing: true };
    restart().receive({ from: "resume" });
    await settle();
    expect(player.snapshot.playing).toBe(false);
    expect(hubs.one.log).not.toContain("transfer here");
  });

  it("gives a page that opens then the volume it has now", async () => {
    const { hubs, player, restart, openPage } = await ended();
    restart().receive({ from: "resume" });
    await settle();
    hubs.one.handlers.onCommand({ type: "setVolume", deviceId: DEVICE, volume: 0.9 });
    await settle(400);
    expect(player.snapshot.volume).toBe(0.9);

    // The page has the volume of before, which it opens with.
    const page = openPage("one");
    await settle();
    expect(page.volume).toHaveBeenCalledExactlyOnceWith(0.9);
    expect(player.snapshot.volume).toBe(0.9);
  });

  it("keeps up with the library by itself, and only without a page", async () => {
    const { hubs, sent, restart, openPage } = await ended();
    restart().receive({ from: "resume" });
    await settle();
    hubs.one.handlers.onLibrary(7);
    hubs.one.handlers.onLibrary(8);
    await settle();
    expect(sent.filter((path) => path.includes("library"))).toEqual(["one /library/sync?after=7"]);

    const page = openPage("one");
    await settle();
    hubs.one.handlers.onLibrary(9);
    await settle();
    expect(page.handlers.onLibrary).toHaveBeenLastCalledWith(9);
    expect(sent.filter((path) => path.includes("library"))).toHaveLength(1);
  });

  it("has nothing to go on with after the user signed out", async () => {
    const { opened, openPage, restart, player } = app();
    const page = openPage("one");
    await settle();
    expect(opened.message).toContain('"account":"one"');
    page.link.stop();
    await settle();
    expect(opened.message).toBeNull();
    player.log = [];
    restart().receive({ from: "resume" });
    await settle();
    expect(player.log).toEqual([]);
  });

  it("plays on when the user closes the app, unless that is to stop it", async () => {
    const { player, hubs, opened, sent, receive, openPage } = app();
    const page = openPage("one");
    await settle();
    void page.link.command(play);
    await settle();
    player.snapshot = { ...player.snapshot, positionSeconds: 0.5, sequence: 90 };
    await settle(500);
    receive({ from: "closed" });
    await settle();
    expect(player.snapshot.playing).toBe(true);

    opened.plays = false;
    receive({ from: "closed" });
    await settle();
    // The track stays with the service, for a headset to resume it.
    expect(player.log.slice(-2)).toEqual(["pause", "end"]);
    expect(hubs.one.log.slice(-2)).toEqual(["paused", "left"]);
    expect(sent).toEqual(["one /plays"]);
    expect(opened.message).toContain('"account":"one"');

    // A page that opens then starts over, with the music where it was.
    hubs.one.session = { ...hubs.one.session, activeDeviceId: null, activeConnectionId: null };
    const again = openPage("one");
    await settle();
    expect(again.state()).toMatchObject({ playing: false });
    void again.link.command({ type: "play" });
    await settle();
    expect(player.snapshot.playing).toBe(true);
  });
});

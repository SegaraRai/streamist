import type { ApiTransport } from "@streamist/client/api-transport";
import type { PlaybackSnapshot } from "@streamist/client/playback-backend";
import {
  EMPTY_SESSION,
  packIds,
  type PlaybackCommand,
  type PlaybackSession,
  type PlaybackState,
} from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { PlaybackConnectHandlers } from "../src/connect.ts";
import type { HostBridge, HostEvent } from "../src/host/bridge.ts";
import { HostLink } from "../src/host/host-link.ts";
import { HostSession } from "../src/host/host-session.ts";
import type { HostMessage, HostSettings, OpenMessage, PageMessage } from "../src/host/protocol.ts";

const DEVICE = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const OTHER = "0198ad68-0e00-7000-8000-00000000000e" as DeviceId;
const TRACKS = ["a", "b", "c", "d"].map(
  (letter) => `0198ad68-0e00-7000-8000-00000000000${letter}` as TrackId,
);
const [, B, C] = TRACKS as [TrackId, TrackId, TrackId];
const SETTINGS: HostSettings = {
  playbackQuality: "low",
  normalization: "off",
  gapless: true,
  volume: 0.5,
  deviceName: "Here",
};
const address = (id: string) => `https://music.example/media/audio/${id}`;

/** In-memory mock of the native player commands and snapshots. */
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

/** In-memory mock of an account's playback hub. */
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

const entities = (ids: readonly string[], titles: Readonly<Record<string, string>> = {}) =>
  ids.map((id) => ({
    entityType: "track",
    id,
    albumId: "album",
    title: titles[id] ?? `Track ${id}`,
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
  }));

/** Builds a `HostSession` and `HostLink` harness wired like the Tauri app. */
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
  const titles: Record<string, string> = {};
  let answers = true;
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
    libraryRevision: () => 7,
    loadOpening: () => opened.message,
    saveOpening: (_account, _profile, message) => {
      opened.message = message;
    },
    forgetOpening: () => {
      opened.message = null;
    },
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
          request: async (path: string, init?: RequestInit) => {
            if (path === "/library/entities") {
              if (!answers) {
                throw new TypeError("offline");
              }
              const { ids } = JSON.parse(init!.body as string) as { ids: TrackId[] };
              return Response.json({
                data: {
                  entities: entities(
                    ids.filter((id) => TRACKS.includes(id)),
                    titles,
                  ),
                },
              });
            }
            if (path.startsWith("/library/track-ids?")) {
              if (!answers) {
                throw new TypeError("offline");
              }
              return Response.json({
                data: {
                  startedAt: new Date(0).toISOString(),
                  ids: packIds(TRACKS),
                },
              });
            }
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

  /** Opens a page-side `HostLink` subscribed to host updates. */
  const openPage = (account: string) => {
    const handlers = {
      onConnection: vi.fn(),
      onDevices: vi.fn(),
      onSession: vi.fn<(session: PlaybackSession) => void>(),
      onNotice: vi.fn(),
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
    /** Restarts `HostSession` with no open window while native playback state persists. */
    restart: () => {
      page = null;
      host = begin();
      return host;
    },
    opened,
    titles,
    setLibraryAnswers: (value: boolean) => {
      answers = value;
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

it("executes page playback commands in the host and publishes state back", async () => {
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
  // Next gapless track is queued via `follow()` even without UI reactive effects.
  expect(player.next?.source).toBe(address(B));

  void page.link.command({ type: "next" });
  await settle();
  expect(player.log.slice(-2)).toEqual(["load one b", "play"]);
  void page.link.command({ type: "pause" });
  await settle();
  expect(page.state()?.playing).toBe(false);
  expect(player.snapshot.playing).toBe(false);
});

it("reports timestamps on the local clock and republishes when playback stalls", async () => {
  const { player, openPage } = app();
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle(600);
  const calls = page.handlers.onSession.mock.calls.length;

  // Position advances at real-time speed: no redundant view updates needed.
  for (let seconds = 0.5; seconds <= 3; seconds += 0.5) {
    player.snapshot = {
      ...player.snapshot,
      positionSeconds: seconds,
      sequence: player.snapshot.sequence + 1,
    };
    await settle(500);
  }
  expect(page.handlers.onSession.mock.calls.length - calls).toBeLessThanOrEqual(2);

  // Playback stalls: host re-anchors position so the page does not extrapolate ahead.
  await settle(3_000);
  const state = page.state();
  expect(
    Math.abs((state?.positionMs ?? 0) + Date.now() - (state?.anchorAt ?? 0) - 3_000),
  ).toBeLessThan(1_100);
});

it("keeps playing when another page opens for the same scope and sends full state", async () => {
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

it("pauses and disconnects the first account before switching to another account", async () => {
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
  // Play history was uploaded under account "one", not account "two".
  expect(sent).toContain("one /plays");
  expect(sent).not.toContain("two /plays");
  expect(plays.size).toBe(0);
  // Account "two" mirrors its active remote device with timestamps adjusted to the local clock.
  expect(second.session().activeConnectionId).toBe("there");
  const state = second.state();
  expect(state?.playing).toBe(true);
  expect(Math.abs((state?.anchorAt ?? 0) - Date.now())).toBeLessThan(2_000);

  void second.link.command({ type: "pause" });
  await settle();
  expect(hubs.two.log).toEqual(["remote pause"]);
  expect(player.snapshot.playing).toBe(false);
});

it("restores and plays the last local queue when the hub is unreachable", async () => {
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

it("updates the system controls when the playing track is edited", async () => {
  const { player, titles, openPage, receive } = app();
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle();
  player.log = [];

  titles[TRACKS[0]!] = "Renamed";
  receive({
    from: "library",
    account: "one",
    profile: "owner",
  });
  await settle();
  expect(player.log).toEqual(["metadata -"]);
});

it("starts playback once the library responds", async () => {
  const { player, openPage, setLibraryAnswers } = app();
  setLibraryAnswers(false);
  const page = openPage("one");
  await settle();
  void page.link.command(play);
  await settle(1_000);
  expect(player.snapshot.playing).toBe(false);

  player.log = [];
  setLibraryAnswers(true);
  void page.link.command(play);
  await settle();
  expect(player.log).toEqual(["load one a", "play"]);
});

it("applies local slider volume immediately and forwards remote volume changes to the page", async () => {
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

it("finalizes and uploads play history before stopping on sign-out", async () => {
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

it("continues playback and updates the page when the hub connection drops", async () => {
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

describe("without an open page", () => {
  /** Plays track B, sets volume, and simulates app process exit while paused. */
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

  it("adopts headset-resumed playback and claims ownership on the hub", async () => {
    const { player, hubs, plays, restart } = await ended();
    hubs.one.session = { ...hubs.one.session, activeDeviceId: null, activeConnectionId: null };
    // Native service resumed playback independently with its own item ID.
    player.snapshot = { ...player.snapshot, item: "saved", positionSeconds: 30, playing: true };

    const host = restart();
    host.receive({ from: "resume" });
    await settle();

    expect(player.log).not.toContain("load one b");
    expect(player.snapshot.playing).toBe(true);
    expect(player.next?.source).toBe(address(C));
    expect(hubs.one.log).toContain("transfer here");

    // Gapless advance to the next track works headlessly just like with an open page.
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

  it("adopts headset-resumed playback of the whole library", async () => {
    const parts = app();
    const page = parts.openPage("one");
    await settle();
    void page.link.command({
      type: "playContext",
      context: {
        kind: "library",
        id: null,
      },
      index: 1,
      trackId: B,
    });
    await settle();
    const { hubs, player, restart } = parts;
    expect(player.snapshot.source).toBe(address(B));
    hubs.one.connectionId = null;
    hubs.one.log = [];
    hubs.one.session = {
      ...hubs.one.session,
      activeDeviceId: null,
      activeConnectionId: null,
    };
    player.next = null;
    player.snapshot = {
      ...player.snapshot,
      item: "saved",
      positionSeconds: 30,
      playing: true,
    };

    restart().receive({
      from: "resume",
    });
    await settle();
    expect(player.snapshot.playing).toBe(true);
    expect(player.next).toMatchObject({
      source: address(C),
    });
    expect(hubs.one.log).toContain("transfer here");
  });

  it("stops headset-resumed playback if another device is already playing", async () => {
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

  it("pushes headless volume changes to a page opened afterwards", async () => {
    const { hubs, player, restart, openPage } = await ended();
    restart().receive({ from: "resume" });
    await settle();
    hubs.one.handlers.onCommand({ type: "setVolume", deviceId: DEVICE, volume: 0.9 });
    await settle(400);
    expect(player.snapshot.volume).toBe(0.9);

    // Newly opened page still has the older stored volume in its `open` message.
    const page = openPage("one");
    await settle();
    expect(page.volume).toHaveBeenCalledExactlyOnceWith(0.9);
    expect(player.snapshot.volume).toBe(0.9);
  });

  it("syncs the library in the host only when no page is open", async () => {
    const { hubs, sent, restart, openPage } = await ended();
    restart().receive({ from: "resume" });
    await settle();
    hubs.one.handlers.onNotice({ type: "library", revision: 7 });
    hubs.one.handlers.onNotice({ type: "library", revision: 8 });
    // Pages read the rest when they open, so the host does nothing about it.
    hubs.one.handlers.onNotice({ type: "account" });
    await settle();
    expect(sent.filter((path) => path.includes("library"))).toEqual(["one /library/revision"]);

    const page = openPage("one");
    await settle();
    hubs.one.handlers.onNotice({ type: "library", revision: 9 });
    await settle();
    expect(page.handlers.onNotice).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "library", revision: 9 }),
    );
    expect(sent.filter((path) => path.includes("library"))).toHaveLength(1);
  });

  it("does not resume anything after sign-out clears the saved opening", async () => {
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

  it("continues or pauses playback on app close according to playsWhenClosed", async () => {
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
    // Leave the track loaded in the native service (without clearing) for headset resume.
    expect(player.log.slice(-2)).toEqual(["pause", "end"]);
    expect(hubs.one.log.slice(-2)).toEqual(["paused", "left"]);
    expect(sent).toEqual(["one /plays"]);
    expect(opened.message).toContain('"account":"one"');

    // Reopening the page starts paused at the saved position.
    hubs.one.session = { ...hubs.one.session, activeDeviceId: null, activeConnectionId: null };
    const again = openPage("one");
    await settle();
    expect(again.state()).toMatchObject({ playing: false });
    void again.link.command({ type: "play" });
    await settle();
    expect(player.snapshot.playing).toBe(true);
  });
});

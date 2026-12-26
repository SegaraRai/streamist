import type { Track } from "@streamist/client/library";
import type {
  PlaybackMedia,
  PlaybackOutput,
  RemotePlayback,
} from "@streamist/client/playback-backend";
import {
  EMPTY_SESSION,
  PAUSED_PLAYER_MILLIS,
  PlaybackHub,
  type HubConnection,
  type PlaybackCommand,
  type PlaybackDeviceInfo,
  type PlaybackServerMessage,
  type PlaybackSession,
} from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import { expect, it, vi } from "vite-plus/test";

import { plainCell } from "../src/cell.ts";
import type { PlaybackConnectHandlers } from "../src/connect.ts";
import type { PlayerCoreHost, PlayerEnvironment } from "../src/environment.ts";
import { PlayerCore } from "../src/player-core.ts";
import { DEFAULT_PLAYBACK_SETTINGS } from "../src/settings.ts";

const HERE = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const PHONE = "0198ad68-0e00-7000-8000-00000000000f" as DeviceId;
const TRACKS = ["a", "b", "c", "d"] as TrackId[];

class Backend extends EventTarget {
  kind = "native" as const;
  source: string | null = null;
  paused = true;
  positionSeconds = 0;
  /** What was asked of it that can be heard. */
  heard: string[] = [];
  async load(media: PlaybackMedia, positionSeconds = 0) {
    this.source = media.source;
    this.positionSeconds = positionSeconds;
    this.paused = true;
    this.heard.push(`load ${media.source}`);
  }
  async play() {
    this.paused = false;
    this.heard.push("play");
  }
  async pause() {
    this.paused = true;
    this.heard.push("pause");
    this.dispatchEvent(new Event("pause"));
  }
  async seek(positionSeconds: number) {
    this.positionSeconds = positionSeconds;
    this.heard.push("seek");
  }
  async setNext() {}
  async prefetch() {}
  requested = 0;
  requestedDevice: string | null = null;
  outputs: readonly PlaybackOutput[] = [];
  async offerOutputs(outputs: readonly PlaybackOutput[]) {
    this.outputs = outputs;
  }
  remote: RemotePlayback | null = null;
  async forwardControls(_forward: boolean, remote: RemotePlayback | null) {
    this.remote = remote;
  }
  async setVolume() {}
  async updateMetadata() {}
  async clear() {}
  async dispose() {}
}

/** The account's hub, as the API runs it. */
class Hub {
  readonly connections: HubConnection[] = [];
  session: PlaybackSession = EMPTY_SESSION;
  readonly #devices = new Map<string, PlaybackDeviceInfo>();
  readonly machine = new PlaybackHub(() => this.connections, {
    session: () => this.session,
    saveSession: (session) => {
      this.session = session;
    },
    device: (id) => this.#devices.get(id) ?? null,
    saveDevice: (device) => void this.#devices.set(device.deviceId, device),
    setAlarm: () => {},
  });

  connect(send: (message: PlaybackServerMessage) => void): HubConnection {
    const connection = {
      id: `connection-${String(++this.#count)}`,
      deviceId: null as DeviceId | null,
      focusedAt: 0,
      send,
      remember(deviceId: DeviceId | null, focusedAt: number) {
        this.deviceId = deviceId;
        this.focusedAt = focusedAt;
      },
    };
    this.connections.push(connection);
    return connection;
  }
  #count = 0;

  close(connection: HubConnection) {
    this.connections.splice(this.connections.indexOf(connection), 1);
    this.machine.close(connection);
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A device at its hub, whose connection can be cut. */
async function setup({ reachable = true } = {}) {
  const tracks = TRACKS.map(
    (id) =>
      ({
        id,
        title: id,
        artist: "",
        album: "",
        duration: 100,
        variants: [{ id, mediaType: "audio/webm; codecs=opus", audioUrl: id, bitrateKbps: 192 }],
      }) as unknown as Track,
  );
  const hub = new Hub();
  const backend = new Backend();
  let handlers!: PlaybackConnectHandlers;
  let connection: HubConnection | null = null;
  let previous: string | undefined;
  let session: PlaybackSession | null = null;
  const receive = (message: PlaybackServerMessage) => {
    switch (message.type) {
      case "welcome":
        session = message.session;
        handlers.onConnection("connected");
        handlers.onDevices(message.devices);
        handlers.onSession(message.session);
        return;
      case "devices":
        handlers.onDevices(message.devices);
        return;
      case "session":
        session = message.session;
        handlers.onSession(message.session);
        return;
      case "activate":
        session = message.session;
        handlers.onSession(message.session);
        handlers.onActivate(message.session, message.command);
        return;
      case "deactivate":
        handlers.onDeactivate();
        return;
      case "command":
        handlers.onCommand(message.command);
        return;
      default:
    }
  };
  const connect = async () => {
    handlers.onConnection("connecting");
    if (!reachable) {
      handlers.onConnection("disconnected");
      return;
    }
    const opened = hub.connect((message) => {
      // What the hub still sends to a connection that was lost reaches nobody.
      if (connection === opened) {
        receive(message);
      }
    });
    connection = opened;
    hub.machine.message(opened, {
      type: "hello",
      device: handlers.device(),
      previousConnectionId: previous,
    });
    previous = opened.id;
    await settle();
  };
  const say = (message: Parameters<PlaybackHub["message"]>[1]) => {
    const from = connection;
    // As over a network, it arrives once the hub is done with what it is sending.
    queueMicrotask(() => {
      if (from && from === connection) {
        hub.machine.message(from, message);
      }
    });
  };
  const environment: PlayerEnvironment = {
    cell: plainCell,
    failed: () => {},
    deviceKind: "windows",
    deviceId: () => HERE,
    isOnline: () => true,
    openBackend: async () => backend,
    silent: false,
    resolveSource: (source) => source,
    offlineUrl: () => undefined,
    readyArtwork: () => undefined,
    prefetchCount: () => 0,
    showInSystemControls: () => {},
    openLink: (_userId, given) => {
      handlers = given;
      return {
        get connectionId() {
          return connection?.id ?? null;
        },
        serverNow: () => Date.now(),
        start: () => void connect(),
        reportState: (state, started) =>
          say({
            type: "state",
            state,
            claim: false,
            generation: session?.generation ?? 0,
            started,
          }),
        command: async (command) => {
          say({
            type: "command",
            commandId: "1",
            command,
          });
          return connection ? null : "offline";
        },
        transfer: (deviceId, play, revision) =>
          say({
            type: "transfer",
            deviceId,
            play,
            revision,
          }),
        stop() {},
        updateDevice() {},
        focus() {},
      };
    },
    loadPlayer: async () => null,
    savePlayer: async () => {},
    holdPlay: () => () => {},
    savePlay: async () => {},
    sendPlays: async () => {},
  };
  const player = new PlayerCore(
    {
      user: {
        id: "user",
      },
      library: {
        tracks,
        track: (id) => tracks.find((track) => track.id === id) ?? null,
        has: (id) => tracks.some((track) => track.id === id),
      },
      device: {
        values: DEFAULT_PLAYBACK_SETTINGS,
        deviceName: "Here",
        set() {},
        watch: () => () => {},
      },
      libraryChanged() {},
      jobsChanged() {},
    } satisfies PlayerCoreHost,
    environment,
  );
  await player.start();
  await player.connect();
  await settle();

  let phone: HubConnection | null = null;
  const asked: PlaybackCommand[] = [];
  return {
    asked,
    hub,
    backend,
    player,
    command: async (command: PlaybackCommand) => {
      await player.command(command);
      await settle();
    },
    /** The connection is lost; the hub may not have noticed yet. */
    lose: async ({ noticed = true } = {}) => {
      const lost = connection;
      connection = null;
      reachable = false;
      if (noticed && lost) {
        hub.close(lost);
      }
      handlers.onConnection("disconnected");
      await settle();
    },
    /** Another attempt to connect, which fails unless the hub is reachable. */
    retry: async (works: boolean) => {
      reachable = works;
      await connect();
    },
    /** Another device takes over with a command. */
    onPhone: (command: PlaybackCommand) => {
      if (!phone) {
        phone = hub.connect((message) => {
          if (message.type === "command") {
            asked.push(message.command);
          }
        });
        hub.machine.message(phone, {
          type: "hello",
          device: { deviceId: PHONE, name: "Phone", kind: "android", canPlay: true, volume: 1 },
        });
      }
      hub.machine.message(phone, { type: "transfer", deviceId: PHONE });
      const { state, generation } = hub.session;
      if (state) {
        const { anchorAt: _, ...rest } = state;
        hub.machine.message(phone, {
          type: "state",
          state: { ...rest, playing: command.type === "play" },
          claim: false,
          generation,
        });
      }
    },
  };
}

const play: PlaybackCommand = { type: "playTracks", trackIds: TRACKS, index: 0, context: null };
const current = (hub: Hub) => hub.session.state?.queue.currentTrackId;

it.each([
  { noticed: true, name: "that the hub noticed" },
  { noticed: false, name: "before the hub notices" },
])("plays through a short loss of the connection $name", async ({ noticed }) => {
  const { hub, backend, player, command, lose, retry } = await setup();
  await command(play);
  const heard = [...backend.heard];
  backend.positionSeconds = 20;
  backend.dispatchEvent(new Event("timeupdate"));

  await lose({
    noticed,
  });
  await retry(false);
  await retry(true);

  expect(backend.heard).toEqual(heard);
  expect(player.playing).toBe(true);
  expect(player.hub.isPlayer).toBe(true);
  // The hub hears where the music is, not where it thought it was.
  expect(hub.session.state).toMatchObject({
    playing: true,
    positionMs: 20_000,
  });
});

it("goes on for as long as the hub is away, and tells it then what plays", async () => {
  const { hub, backend, player, command, lose, retry } = await setup();
  await command(play);
  await lose();
  // The hub gave up waiting for this device.
  hub.machine.alarm();
  expect(hub.session).toMatchObject({
    activeDeviceId: null,
    state: { playing: false },
  });

  await command({
    type: "next",
  });
  await retry(false);
  await command({
    type: "next",
  });
  const heard = [...backend.heard];
  await retry(true);

  expect(backend.heard).toEqual(heard);
  expect(player.current?.id).toBe("c");
  expect(player.playing).toBe(true);
  expect(hub.session).toMatchObject({
    activeDeviceId: HERE,
    state: {
      playing: true,
    },
  });
  expect(current(hub)).toBe("c");
  expect(hub.session.history[0]?.trackId).toBe("c");

  await command({
    type: "next",
  });
  expect(current(hub)).toBe("d");
});

it("keeps what was started without the hub through failed attempts to reach it", async () => {
  const { hub, backend, player, command, retry } = await setup({ reachable: false });
  await command(play);
  await retry(false);
  await retry(false);
  expect(player.playing).toBe(true);
  expect(backend.paused).toBe(false);

  await retry(true);
  expect(backend.paused).toBe(false);
  expect(hub.session).toMatchObject({
    activeDeviceId: HERE,
    state: {
      playing: true,
    },
  });
});

it("stops when another device plays by the time the hub is back", async () => {
  const { backend, player, command, lose, retry, onPhone } = await setup();
  await command(play);
  await lose();
  onPhone({
    type: "play",
  });
  expect(backend.paused).toBe(false);

  await retry(true);
  expect(backend.paused).toBe(true);
  expect(player.hub.target).toBe("remote");
});

it("plays on when the other device only has the music paused", async () => {
  const { hub, backend, command, lose, retry, onPhone } = await setup();
  await command(play);
  await lose();
  onPhone({
    type: "pause",
  });

  await retry(true);
  expect(backend.paused).toBe(false);
  expect(hub.session).toMatchObject({
    activeDeviceId: HERE,
    state: {
      playing: true,
    },
  });
});

it.each([
  { name: "takes over", before: null },
  { name: "goes on from its pause", before: { type: "pause" } as const },
])("leaves playback to a device that $name while this one asks for it", async ({ before }) => {
  const { hub, backend, player, command, lose, retry, onPhone } = await setup();
  await command(play);
  await lose();
  hub.machine.alarm();
  if (before) {
    onPhone(before);
  }
  const back = retry(true);
  // The hub has said that nobody plays, but not heard yet what this device makes of it.
  onPhone({
    type: "play",
  });
  await back;

  expect(hub.session).toMatchObject({
    activeDeviceId: PHONE,
    state: {
      playing: true,
    },
  });
  expect(backend.paused).toBe(true);
  expect(player.hub.target).toBe("remote");
});

it("asks again when the session changed in a way that does not matter", async () => {
  const { hub, backend, command, lose, retry } = await setup();
  await command(play);
  await lose();
  hub.machine.alarm();
  const heard = [...backend.heard];
  const back = retry(true);
  hub.machine.forgetHistory({
    playIds: hub.session.history.map(({ id }) => id),
    range: null,
  });
  await back;

  expect(backend.heard).toEqual(heard);
  expect(hub.session).toMatchObject({
    activeDeviceId: HERE,
    state: {
      playing: true,
    },
  });
});

it("hands in where it was paused meanwhile, unless somebody else played since", async () => {
  const alone = await setup();
  await alone.command(play);
  await alone.lose();
  alone.hub.machine.alarm();
  await alone.command({
    type: "next",
  });
  await alone.command({
    type: "pause",
  });
  await alone.retry(true);
  expect(alone.player.current?.id).toBe("b");
  expect(alone.hub.session.state?.playing).toBe(false);
  expect(current(alone.hub)).toBe("b");

  const followed = await setup();
  await followed.command(play);
  await followed.lose();
  await followed.command({
    type: "next",
  });
  await followed.command({
    type: "pause",
  });
  followed.onPhone({
    type: "pause",
  });
  await followed.retry(true);
  expect(followed.player.current?.id).toBe("a");
  expect(followed.hub.session.activeDeviceId).toBe(PHONE);
});

it("does not take playback back when it only stood paused", async () => {
  const { hub, command, lose, retry } = await setup();
  await command(play);
  await command({
    type: "pause",
  });
  await lose();
  hub.machine.alarm();
  await retry(true);
  expect(hub.session.activeDeviceId).toBeNull();
  expect(current(hub)).toBe("a");
});

it("stops showing another device as playing while the hub is away", async () => {
  const { player, command, lose, retry, onPhone } = await setup();
  await command(play);
  onPhone({
    type: "play",
  });
  await settle();
  expect(player.playing).toBe(true);
  await lose();
  expect(player.playing).toBe(false);
  await retry(true);
  expect(player.playing).toBe(true);
  expect(player.hub.target).toBe("remote");
});

it("obeys at once while it plays, also on a connection that has silently died", async () => {
  const { hub, backend, player, command } = await setup();
  await command(play);
  const machine = vi.spyOn(hub.machine, "message").mockImplementation(() => {});
  await command({
    type: "next",
  });
  expect(player.current?.id).toBe("b");
  expect(backend.source).toBe("b");
  machine.mockRestore();
});

it("gives the system's controls what another device plays, and passes on what they ask", async () => {
  const { backend, player, command, onPhone, asked, lose } = await setup();
  await command(play);
  player.follow();
  expect(backend.remote).toBeNull();

  onPhone({ type: "play" });
  await settle();
  player.follow();
  expect(backend.remote).toMatchObject({
    deviceId: PHONE,
    device: "Phone",
    kind: "android",
    playing: true,
    volume: 1,
    media: { title: "a", source: "a" },
  });
  const shown = backend.remote;
  player.follow();
  expect(backend.remote).toBe(shown);

  const ask = async (name: string, requested = 0) => {
    backend.requested = requested;
    backend.dispatchEvent(new Event(name));
    await settle();
  };
  await ask("seekrequest", 42);
  await ask("volumerequest", 0.4);
  await ask("nexttrack");
  // It plays already, so only the other button means anything.
  await ask("playrequest");
  await ask("pauserequest");
  expect(asked).toEqual([
    { type: "seek", positionMs: 42_000 },
    { type: "setVolume", deviceId: PHONE, volume: 0.4 },
    { type: "next" },
    { type: "pause" },
  ]);

  await lose();
  player.follow();
  expect(backend.remote).toBeNull();
});

it("brings playback here when the system's controls ask for it", async () => {
  const { backend, hub, player, command, onPhone } = await setup();
  await command(play);
  onPhone({ type: "play" });
  await settle();
  const elsewhere = hub.session.activeConnectionId;
  backend.dispatchEvent(new Event("transferrequest"));
  await settle();
  expect(hub.session.activeConnectionId).not.toBe(elsewhere);
  expect(player.playing).toBe(true);

  // It is here already, as after a request that came twice.
  const here = hub.session.generation;
  backend.dispatchEvent(new Event("transferrequest"));
  await settle();
  expect(hub.session.generation).toBe(here);
});

it("offers the other devices, and plays on the one that the system's controls ask for", async () => {
  const { backend, hub, player, command, onPhone } = await setup();
  await command(play);
  player.follow();
  expect(backend.outputs).toEqual([]);

  // It has only been there so far.
  onPhone({
    type: "play",
  });
  await settle();
  const ask = async (device: string | null) => {
    backend.requestedDevice = device;
    backend.dispatchEvent(new Event("transferrequest"));
    await settle();
  };
  await ask(null);
  player.follow();
  expect(backend.outputs).toEqual([
    {
      id: PHONE,
      name: "Phone",
      kind: "android",
      volume: 1,
    },
  ]);
  expect(hub.session.activeDeviceId).not.toBe(PHONE);

  await ask("gone");
  expect(hub.session.activeDeviceId).not.toBe(PHONE);
  await ask(PHONE);
  expect(hub.session.activeDeviceId).toBe(PHONE);
});

it("comes here paused when the system's controls stop the other device", async () => {
  const { backend, hub, player, command, onPhone } = await setup();
  await command(play);
  onPhone({ type: "play" });
  await settle();
  expect(hub.session.activeDeviceId).toBe(PHONE);
  expect(hub.session.state?.playing).toBe(true);

  const heard = backend.heard.length;
  backend.dispatchEvent(new Event("stoprequest"));
  await settle();
  expect(hub.session.activeDeviceId).not.toBe(PHONE);
  expect(hub.session.state?.playing).toBe(false);
  expect(player.playing).toBe(false);
  expect(backend.heard.slice(heard)).not.toContain("play");
});

it("shows another device while it is paused, and acts here once that one is dormant", async () => {
  const { asked, hub, backend, player, command, onPhone } = await setup();
  await command(play);
  onPhone({
    type: "pause",
  });
  await settle();
  player.follow();
  expect(player.hub.target).toBe("remote");
  expect(player.hub.remoteDevice?.name).toBe("Phone");
  expect(backend.remote?.device).toBe("Phone");

  hub.session = {
    ...hub.session,
    pausedAt: Date.now() - PAUSED_PLAYER_MILLIS,
  };
  hub.machine.alarm();
  await settle();
  player.follow();
  expect(player.hub.target).toBe("local");
  expect(player.hub.remoteDevice).toBeNull();
  expect(backend.remote).toBeNull();
  expect(player.current?.id).toBe("a");

  await command({ type: "play" });
  expect(asked).toEqual([]);
  expect(backend.paused).toBe(false);
  expect(hub.session.activeDeviceId).toBe(HERE);
});

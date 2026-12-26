import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { DeviceId, TrackId } from "../primitives.ts";
import {
  EMPTY_SESSION,
  PlaybackHub,
  PAUSED_PLAYER_MILLIS,
  RECONNECT_GRACE_MILLIS,
  playbackSummary,
  type HubConnection,
  type ParsedPlaybackClientMessage,
} from "./playback-hub.ts";
import type {
  PlaybackDeviceInfo,
  PlaybackServerMessage,
  PlaybackSession,
  PlaybackState,
} from "./playback.ts";

const desk = "0198ad68-0e00-7000-8000-00000000000d" as DeviceId;
const phone = "0198ad68-0e00-7000-8000-00000000000f" as DeviceId;
const track = "0198ad68-0e00-7000-8000-000000000001" as TrackId;

class FakeConnection implements HubConnection {
  deviceId: DeviceId | null = null;
  focusedAt = 0;
  readonly sent: PlaybackServerMessage[] = [];
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  send(message: PlaybackServerMessage) {
    this.sent.push(message);
  }

  remember(deviceId: DeviceId | null, focusedAt: number) {
    this.deviceId = deviceId;
    this.focusedAt = focusedAt;
  }

  last<T extends PlaybackServerMessage["type"]>(type: T) {
    return this.sent.findLast(
      (message): message is Extract<PlaybackServerMessage, { type: T }> => message.type === type,
    );
  }
}

let now: number;
let connections: FakeConnection[];
let session: PlaybackSession;
let devices: Map<string, PlaybackDeviceInfo>;
let alarm: number | null;
let hub: PlaybackHub;

beforeEach(() => {
  now = 1_000_000;
  connections = [];
  session = EMPTY_SESSION;
  devices = new Map();
  alarm = null;
  hub = new PlaybackHub(
    () => connections,
    {
      session: () => session,
      saveSession: (next) => (session = next),
      device: (id) => devices.get(id) ?? null,
      saveDevice: (device) => devices.set(device.deviceId, device),
      setAlarm: (at) => (alarm = at),
    },
    () => now,
  );
});

function connect(id: string, deviceId: DeviceId, options: Partial<PlaybackDeviceInfo> = {}) {
  const connection = new FakeConnection(id);
  connections.push(connection);
  send(connection, {
    type: "hello",
    device: {
      deviceId,
      name: id,
      kind: "web",
      canPlay: true,
      volume: 0.5,
      ...options,
    },
  });
  return connection;
}

function send(connection: FakeConnection, message: ParsedPlaybackClientMessage) {
  hub.message(connection, message);
}

function disconnect(connection: FakeConnection) {
  connections = connections.filter((candidate) => candidate !== connection);
  hub.close(connection);
}

const playing: PlaybackState = {
  queue: {
    id: "q",
    context: null,
    trackIds: [track],
    startedAt: "2026-01-01T00:00:00.000Z",
    start: 0,
    seed: null,
    ops: [],
    current: 0,
    currentTrackId: track,
  },
  playing: true,
  positionMs: 0,
  repeat: "off",
  shuffled: false,
};

function command(connection: FakeConnection, type: "play" | "pause") {
  send(connection, {
    type: "command",
    commandId: "c",
    command: { type },
  });
}

/** The connection starts playing by itself. */
function claim(connection: FakeConnection, state: Partial<PlaybackState> = {}) {
  send(connection, {
    type: "state",
    state: {
      ...playing,
      ...state,
    },
    generation: session.generation,
    claim: true,
  });
}

describe("playback hub", () => {
  it("routes starts to the caller when idle, keeps live and recently paused audio, and moves audio paused long ago", () => {
    const first = connect("one", desk);
    const second = connect("two", desk);
    const mobile = connect("phone", phone);
    command(first, "play");
    expect(first.last("activate")?.command?.type).toBe("play");
    claim(first);
    command(second, "play");
    expect(first.last("command")?.command.type).toBe("play");
    expect(second.last("activate")).toBeUndefined();
    claim(first, { playing: false, positionMs: 8000 });
    expect(session.pausedAt).toBe(now);
    now += PAUSED_PLAYER_MILLIS - 1;
    // Reports while paused, such as a seek, do not restart the clock.
    claim(first, { playing: false, positionMs: 9000 });
    command(mobile, "play");
    expect(first.last("command")?.command.type).toBe("play");
    expect(mobile.last("activate")).toBeUndefined();
    now += 1;
    command(mobile, "play");
    expect(mobile.last("activate")?.session.state?.positionMs).toBe(9000);
    expect(first.last("deactivate")).toBeDefined();
    disconnect(mobile);
    command(second, "play");
    expect(session.activeConnectionId).toBe("two");
    expect(alarm).toBe(now + PAUSED_PLAYER_MILLIS);
    claim(second);
    expect(alarm).toBeNull();
  });

  it("tells the devices when a paused player becomes dormant, and when it goes on", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    const shown = () => remote.last("devices")?.devices.find(({ active }) => active)?.deviceId;
    claim(player);
    expect(alarm).toBeNull();
    claim(player, { playing: false });
    expect(alarm).toBe(now + PAUSED_PLAYER_MILLIS);
    expect(session.dormant).toBeUndefined();
    expect(shown()).toBe(desk);

    now += PAUSED_PLAYER_MILLIS;
    hub.alarm();
    expect(remote.last("session")?.session).toMatchObject({
      dormant: true,
      activeConnectionId: "desk",
    });
    expect(shown()).toBeUndefined();
    expect(player.last("deactivate")).toBeUndefined();

    claim(player);
    expect(remote.last("session")?.session.dormant).toBeUndefined();
    expect(shown()).toBe(desk);
  });

  it("does what the user asks on the device itself while the player is dormant", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    claim(player, { playing: false });
    const next = {
      type: "command",
      commandId: "c",
      command: {
        type: "next",
      },
    } as const;
    send(remote, next);
    expect(player.last("command")?.command.type).toBe("next");
    expect(remote.last("activate")).toBeUndefined();

    now += PAUSED_PLAYER_MILLIS;
    send(remote, next);
    expect(remote.last("activate")?.command?.type).toBe("next");
    expect(player.last("deactivate")).toBeDefined();
    expect(session).toMatchObject({
      activeDeviceId: phone,
      pausedAt: now,
    });
    expect(session.dormant).toBeUndefined();
  });

  it("wakes a dormant player when it is chosen, but not when it reconnects", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    claim(player, { playing: false });
    now += PAUSED_PLAYER_MILLIS;
    hub.alarm();
    disconnect(player);
    const back = connect("desk-again", desk);
    expect(back.last("activate")?.session.dormant).toBe(true);
    expect(session.dormant).toBe(true);
    expect(alarm).toBeNull();

    send(remote, { type: "transfer", deviceId: desk });
    expect(session).toMatchObject({
      activeConnectionId: "desk-again",
      pausedAt: now,
    });
    expect(session.dormant).toBeUndefined();
    expect(alarm).toBe(now + PAUSED_PLAYER_MILLIS);
    expect(remote.last("devices")?.devices.find(({ active }) => active)?.deviceId).toBe(desk);
  });

  it("forgets the recent tracks that were erased, and tells the devices", () => {
    const entry = (id: string, startedAt: number) => ({ id, trackId: track, startedAt });
    const connection = new FakeConnection("a");
    connection.deviceId = desk;
    connections.push(connection);
    session = { ...EMPTY_SESSION, history: [entry("c", 30), entry("b", 20), entry("a", 10)] };
    hub.forgetHistory({ playIds: ["b"], range: null });
    expect(session.history.map(({ id }) => id)).toEqual(["c", "a"]);
    hub.forgetHistory({ playIds: [], range: { from: 30, until: 40 } });
    expect(session.history.map(({ id }) => id)).toEqual(["a"]);
    expect(connection.last("session")?.session.history).toHaveLength(1);
    const { revision } = session;
    hub.forgetHistory({ playIds: ["unknown"], range: null });
    expect(session.revision).toBe(revision);
  });

  it("counts a paused transfer as a fresh pause and forgets the pause once playing", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    claim(player, { playing: false });
    now += PAUSED_PLAYER_MILLIS;
    hub.transfer(phone, false, null);
    expect(session.pausedAt).toBe(now);
    command(player, "play");
    expect(remote.last("command")?.command.type).toBe("play");
    expect(player.last("activate")).toBeUndefined();
    claim(remote);
    expect(session.pausedAt).toBeUndefined();
  });

  it("rejects a delayed report after a round trip to another player", () => {
    const player = connect("desk", desk);
    connect("phone", phone);
    command(player, "play");
    const generation = session.generation;
    hub.transfer(phone, undefined, null);
    hub.transfer(desk, undefined, null);
    send(player, {
      type: "state",
      state: playing,
      claim: false,
      generation,
      started: "late",
    });
    expect(session.state).toBeNull();
    expect(session.history).toEqual([]);
  });

  it("bounds successful starts, deduplicates retries and projects distinct tracks for home", () => {
    const player = connect("desk", desk);
    command(player, "play");
    const report = (started: string) =>
      send(player, {
        type: "state",
        state: playing,
        generation: session.generation,
        claim: false,
        started,
      });
    for (let i = 0; i < 55; i++) {
      report(String(i));
    }
    report("54");
    send(player, {
      type: "state",
      state: { ...playing, playing: false },
      generation: session.generation,
      claim: false,
      started: "paused",
    });
    expect(session.history).toHaveLength(50);
    expect(session.history?.at(-1)?.id).toBe("5");
    expect(session.history?.[0]?.id).toBe("54");
    expect(playbackSummary(session).trackIds).toEqual([track]);
    disconnect(player);
    hub.alarm();
    expect(connect("new", phone).last("welcome")?.session.history).toHaveLength(50);
  });

  it("lists connected devices once, however many connections each has", () => {
    connect("desk-1", desk);
    connect("desk-2", desk);
    const remote = connect("phone", phone);
    expect(hub.devices().map(({ deviceId }) => deviceId)).toEqual([desk, phone]);
    expect(remote.last("welcome")?.devices).toHaveLength(2);
  });

  it("makes the device that starts playing the player, and remotes control it", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    claim(player);
    expect(session).toMatchObject({
      activeDeviceId: desk,
      activeConnectionId: "desk",
      lastActiveDeviceId: desk,
      state: { playing: true, anchorAt: now },
    });
    expect(remote.last("session")?.session.activeDeviceId).toBe(desk);
    expect(remote.last("devices")?.devices.find(({ active }) => active)?.deviceId).toBe(desk);

    command(remote, "pause");
    expect(player.last("command")).toEqual({ type: "command", command: { type: "pause" } });
    expect(remote.last("result")).toMatchObject({ error: null });
  });

  it("refuses a remote command with nowhere to play, then plays on the last device", () => {
    const remote = connect("phone", phone, { canPlay: false });
    command(remote, "play");
    expect(remote.last("result")).toMatchObject({ error: "no_active_device" });

    command(remote, "pause");
    expect(remote.last("result")).toMatchObject({ error: "no_active_device" });

    const player = connect("desk", desk);
    claim(player, { playing: false });
    disconnect(player);
    now += RECONNECT_GRACE_MILLIS;
    hub.alarm();
    expect(session.activeDeviceId).toBeNull();

    const back = connect("desk-again", desk);
    command(remote, "play");
    expect(back.last("activate")).toMatchObject({ command: { type: "play" } });
  });

  it("keeps only the playing connection's state, anchored to the hub clock", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    claim(player);
    now += 1_000;
    send(remote, {
      type: "state",
      state: { ...playing, positionMs: 99_000 },
      generation: session.generation,
      claim: false,
    });
    expect(session.state).toMatchObject({ positionMs: 0 });
    send(player, {
      type: "state",
      state: { ...playing, positionMs: 1_000 },
      generation: session.generation,
      claim: false,
    });
    expect(session.state).toMatchObject({ positionMs: 1_000, anchorAt: now });
    expect(remote.last("session")?.session.state?.queue.currentTrackId).toBe(track);
  });

  it("transfers playback with the position it reached", () => {
    const player = connect("desk", desk);
    const other = connect("phone", phone);
    claim(player);
    now += 30_000;
    send(player, { type: "transfer", deviceId: phone });
    expect(player.last("deactivate")).toBeDefined();
    expect(other.last("activate")?.session).toMatchObject({
      activeDeviceId: phone,
      state: { positionMs: 30_000, playing: true },
    });
    // The old player's late report is dropped.
    send(player, {
      type: "state",
      state: { ...playing, playing: false },
      generation: session.generation,
      claim: false,
    });
    expect(session.state?.playing).toBe(true);
  });

  it("refuses a transfer that was decided on a session that has changed since", () => {
    const desktop = connect("desktop", desk);
    const mobile = connect("mobile", phone);
    const { revision } = session;
    send(mobile, {
      type: "transfer",
      deviceId: phone,
      revision,
    });
    expect(session.activeConnectionId).toBe("mobile");

    send(desktop, {
      type: "transfer",
      deviceId: desk,
      revision,
    });
    expect(session.activeConnectionId).toBe("mobile");
    expect(mobile.last("deactivate")).toBeUndefined();

    send(desktop, {
      type: "transfer",
      deviceId: desk,
      revision: session.revision,
    });
    expect(session.activeConnectionId).toBe("desktop");
  });

  it("plays in the tab last in the foreground, and moves to a tab that starts playing", () => {
    const first = connect("tab-1", desk);
    now += 1;
    const second = connect("tab-2", desk);
    now += 1;
    send(first, { type: "focus" });
    const remote = connect("phone", phone);
    send(remote, { type: "transfer", deviceId: desk, play: true });
    expect(first.last("activate")).toBeDefined();
    expect(second.last("activate")).toBeUndefined();

    claim(second);
    expect(first.last("deactivate")).toBeDefined();
    expect(session).toMatchObject({ activeDeviceId: desk, activeConnectionId: "tab-2" });
  });

  it("waits for a dropped player to return before pausing", () => {
    const player = connect("desk", desk);
    const remote = connect("phone", phone);
    claim(player);
    disconnect(player);
    expect(alarm).toBe(now + RECONNECT_GRACE_MILLIS);
    expect(session.activeDeviceId).toBe(desk);

    const back = connect("desk-reconnected", desk);
    expect(back.last("activate")).toMatchObject({ command: null });
    expect(alarm).toBeNull();

    now += 5_000;
    disconnect(back);
    now += RECONNECT_GRACE_MILLIS;
    hub.alarm();
    expect(session).toMatchObject({
      activeDeviceId: null,
      lastActiveDeviceId: desk,
    });
    // Where it was lost: nobody heard what would have played while the hub waited.
    expect(session.state).toMatchObject({
      playing: false,
      positionMs: 5_000,
      anchorAt: now,
    });
    expect(session.pausedAt).toBe(now);
    expect(remote.last("devices")?.devices.every(({ active }) => !active)).toBe(true);
  });

  it("counts on while it waits, for a player that comes back", () => {
    const player = connect("desk", desk);
    claim(player);
    now += 5_000;
    disconnect(player);
    now += 3_000;
    const back = connect("desk-reconnected", desk);
    expect(back.last("activate")?.session.state).toMatchObject({
      playing: true,
      positionMs: 8_000,
    });
  });

  it("hands playing over to the connection that replaces a half-open one", () => {
    const stale = connect("desk", desk);
    claim(stale);
    const fresh = new FakeConnection("desk-new");
    connections.push(fresh);
    send(fresh, {
      type: "hello",
      device: { deviceId: desk, name: "Desk", kind: "web", canPlay: true, volume: null },
      previousConnectionId: "desk",
    });
    expect(fresh.last("activate")).toBeDefined();
    expect(stale.last("deactivate")).toBeDefined();
    // The device keeps the volume it reported before.
    expect(devices.get(desk)?.volume).toBe(0.5);
  });

  it("sends volume to the named device, not the one playing", () => {
    const player = connect("desk", desk);
    const other = connect("phone", phone);
    claim(player);
    expect(
      hub.control({
        type: "command",
        command: { type: "setVolume", deviceId: phone, volume: 0.2 },
      }),
    ).toBeNull();
    expect(other.last("command")?.command).toMatchObject({ type: "setVolume", volume: 0.2 });
    expect(player.last("command")).toBeUndefined();
    send(other, { type: "device", volume: 0.2 });
    expect(hub.devices().find(({ deviceId }) => deviceId === phone)?.volume).toBe(0.2);
  });

  it("lets an agent pick the device when none plays", () => {
    const player = connect("desk", desk);
    connect("cli-like", phone, { canPlay: false });
    expect(hub.control({ type: "command", command: { type: "play" }, deviceId: phone })).toBe(
      "not_playable",
    );
    expect(hub.control({ type: "command", command: { type: "play" }, deviceId: desk })).toBeNull();
    expect(player.last("activate")).toBeDefined();
  });
});

describe("library changes", () => {
  it("tells every connected device the library's revision", () => {
    const deskPage = connect("desk", desk);
    const phonePage = connect("phone", phone);
    const stranger = new FakeConnection("stranger");
    connections.push(stranger);

    hub.libraryChanged(42);

    expect(deskPage.last("library")).toEqual({ type: "library", revision: 42 });
    expect(phonePage.last("library")).toEqual({ type: "library", revision: 42 });
    // A connection that has not said hello is no page yet.
    expect(stranger.sent).toEqual([]);
  });

  it("tells every connected device that the imports moved on", () => {
    const deskPage = connect("desk", desk);
    const stranger = new FakeConnection("stranger");
    connections.push(stranger);

    hub.jobsChanged();

    expect(deskPage.last("jobs")).toEqual({ type: "jobs" });
    expect(stranger.sent).toEqual([]);
  });
});

import { EMPTY_SESSION, type PlaybackSession } from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";
import { describe, expect, it } from "vite-plus/test";

import { keepsOwnPlayback } from "./rejoin.ts";

const HERE = "here" as DeviceId;
const PHONE = "phone" as DeviceId;

const state = (playing: boolean) => ({ playing }) as PlaybackSession["state"];

/** What may have become of the session while this device, its player, was away. */
const sessions = {
  "the hub has not noticed": {
    wasPlayer: true,
    session: {
      activeDeviceId: HERE,
      activeConnectionId: "lost",
      lastActiveDeviceId: HERE,
      state: state(true),
    },
  },
  "the hub waits for this device": {
    wasPlayer: false,
    session: {
      activeDeviceId: HERE,
      lastActiveDeviceId: HERE,
      state: state(true),
    },
  },
  "the hub gave up waiting": {
    wasPlayer: false,
    session: {
      lastActiveDeviceId: HERE,
      state: state(false),
    },
  },
  "another device plays": {
    wasPlayer: false,
    session: {
      activeDeviceId: PHONE,
      activeConnectionId: "phone",
      lastActiveDeviceId: PHONE,
      state: state(true),
    },
  },
  "another tab of this device plays": {
    wasPlayer: false,
    session: {
      activeDeviceId: HERE,
      activeConnectionId: "tab",
      lastActiveDeviceId: HERE,
      state: state(true),
    },
  },
  "another device played and may come back": {
    wasPlayer: false,
    session: {
      activeDeviceId: PHONE,
      lastActiveDeviceId: PHONE,
      state: state(true),
    },
  },
  "another device is paused": {
    wasPlayer: false,
    session: {
      activeDeviceId: PHONE,
      activeConnectionId: "phone",
      lastActiveDeviceId: PHONE,
      state: state(false),
    },
  },
  "another device played and left": {
    wasPlayer: false,
    session: {
      lastActiveDeviceId: PHONE,
      state: state(false),
    },
  },
} satisfies Record<string, { wasPlayer: boolean; session: Partial<PlaybackSession> }>;

type Situation = keyof typeof sessions;

const keeps = (situation: Situation, here: { playing: boolean; ahead: boolean }) => {
  const { wasPlayer, session } = sessions[situation];
  return keepsOwnPlayback({ ...here, deviceId: HERE, wasPlayer }, { ...EMPTY_SESSION, ...session });
};

describe.each<{ situation: Situation; playing: boolean; paused: boolean }>([
  { situation: "the hub has not noticed", playing: true, paused: true },
  { situation: "the hub waits for this device", playing: true, paused: true },
  { situation: "the hub gave up waiting", playing: true, paused: true },
  { situation: "another device plays", playing: false, paused: false },
  { situation: "another tab of this device plays", playing: false, paused: false },
  { situation: "another device played and may come back", playing: false, paused: false },
  { situation: "another device is paused", playing: true, paused: false },
  { situation: "another device played and left", playing: true, paused: false },
])("when $situation", ({ situation, playing, paused }) => {
  it(`${playing ? "goes on" : "stops"} if it plays`, () => {
    expect(keeps(situation, { playing: true, ahead: true })).toBe(playing);
    // Also what was started without the hub, before this device ever lost it.
    expect(keeps(situation, { playing: true, ahead: false })).toBe(playing);
  });

  it(`${paused ? "hands in" : "gives up"} where it was paused since`, () => {
    expect(keeps(situation, { playing: false, ahead: true })).toBe(paused);
  });

  it("takes what the hub has if it only stood paused", () => {
    expect(keeps(situation, { playing: false, ahead: false })).toBe(false);
  });
});

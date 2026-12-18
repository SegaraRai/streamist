import { describe, expect, it } from "vite-plus/test";

import {
  PlaybackClientMessageSchema,
  PlaybackServerMessageSchema,
  pausedPlaybackState,
  playbackPositionMs,
  type AnchoredPlaybackState,
} from "./playback.ts";

const deviceId = "0198ad68-0e00-7000-8000-000000000001";
const trackId = "0198ad68-0e00-7000-8000-000000000002";

const state: AnchoredPlaybackState = {
  queue: {
    trackIds: [trackId as AnchoredPlaybackState["queue"]["trackIds"][number]],
    entryIds: [0],
    user: [],
    natural: [0],
    current: 0,
    nextId: 1,
    context: null,
  },
  playing: true,
  positionMs: 10_000,
  repeat: "off",
  shuffled: false,
  anchorAt: 1_000,
};

describe("playback position", () => {
  it("advances from the anchor while playing and holds while paused", () => {
    expect(playbackPositionMs(state, 4_000)).toBe(13_000);
    expect(playbackPositionMs({ ...state, playing: false }, 4_000)).toBe(10_000);
    // A clock behind the anchor never moves the position back.
    expect(playbackPositionMs(state, 500)).toBe(10_000);
  });

  it("pauses where the position stands", () => {
    expect(pausedPlaybackState(state, 6_000)).toMatchObject({
      playing: false,
      positionMs: 15_000,
      anchorAt: 6_000,
    });
  });
});

describe("playback protocol", () => {
  it("accepts a device introduction and a state that does not claim by default", () => {
    expect(
      PlaybackClientMessageSchema.parse({
        type: "hello",
        device: { deviceId, name: "Desk", kind: "web", canPlay: true, volume: 0.7 },
      }).type,
    ).toBe("hello");
    expect(
      PlaybackClientMessageSchema.parse({
        type: "state",
        state: {
          queue: {
            trackIds: [trackId],
            entryIds: [0],
            user: [],
            natural: [0],
            current: 0,
            nextId: 1,
            context: null,
          },
          playing: true,
          positionMs: 0,
          repeat: "off",
          shuffled: false,
        },
      }),
    ).toMatchObject({ claim: false });
  });

  it("rejects invalid volumes, empty queues and unknown messages", () => {
    expect(PlaybackClientMessageSchema.safeParse({ type: "device", volume: 4 }).success).toBe(
      false,
    );
    expect(
      PlaybackClientMessageSchema.safeParse({
        type: "command",
        commandId: "c1",
        command: { type: "playTracks", trackIds: [], index: 0 },
      }).success,
    ).toBe(false);
    expect(PlaybackServerMessageSchema.safeParse({ type: "requestState" }).success).toBe(false);
  });
});

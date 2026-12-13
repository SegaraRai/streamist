import { describe, expect, it } from "vite-plus/test";

import { isNewerPlaybackMessage, PlaybackMessageSchema } from "./playback.ts";

const deviceId = "0198ad68-0e00-7000-8000-000000000001";
const trackId = "0198ad68-0e00-7000-8000-000000000002";

describe("playback protocol", () => {
  it("accepts a bounded versioned playback state", () => {
    expect(
      PlaybackMessageSchema.parse({
        schemaVersion: 1,
        type: "state",
        deviceId,
        sequence: 4,
        sentAt: "2026-07-31T00:00:00.000Z",
        state: {
          currentTrackId: trackId,
          queueIds: [trackId],
          positionMs: 12_000,
          playing: true,
          volume: 0.7,
          repeat: "all",
          shuffled: false,
          quality: "auto",
          selectedVariantId: null,
        },
      }).type,
    ).toBe("state");
  });

  it("rejects unversioned and invalid-volume payloads", () => {
    expect(
      PlaybackMessageSchema.safeParse({
        type: "state",
        deviceId,
        sequence: 1,
        sentAt: "2026-07-31T00:00:00.000Z",
        state: { volume: 4 },
      }).success,
    ).toBe(false);
  });

  it("drops duplicate and reordered messages per device", () => {
    const message = PlaybackMessageSchema.parse({
      schemaVersion: 1,
      type: "requestState",
      deviceId,
      sequence: 7,
      sentAt: "2026-07-31T00:00:00.000Z",
    });
    expect(isNewerPlaybackMessage(message, new Map([[deviceId, 6]]))).toBe(true);
    expect(isNewerPlaybackMessage(message, new Map([[deviceId, 7]]))).toBe(false);
  });
});

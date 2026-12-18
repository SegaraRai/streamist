import { describe, expect, it } from "vite-plus/test";

import {
  parseOfflineAudioQuality,
  parseOfflineImageMaxWidth,
  parsePlaybackQuality,
  storeOfflineAudioQuality,
  storeOfflineImageMaxWidth,
  storePlaybackQuality,
  storedOfflineAudioQuality,
  storedOfflineImageMaxWidth,
  storedPlaybackQuality,
} from "./device-settings";

describe("device playback quality", () => {
  it.each(["auto", "low", "high"] as const)("accepts %s", (quality) => {
    expect(parsePlaybackQuality(quality)).toBe(quality);
  });

  it("falls back to auto for absent or invalid values", () => {
    expect(parsePlaybackQuality(null)).toBe("auto");
    expect(parsePlaybackQuality("lossless")).toBe("auto");
  });

  it("persists independently of the signed-in user", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    storePlaybackQuality("high", storage);

    expect(storedPlaybackQuality(storage)).toBe("high");
  });
});

describe("device offline quality", () => {
  it("defaults offline audio to low and artwork width to 960", () => {
    expect(parseOfflineAudioQuality(null)).toBe("low");
    expect(parseOfflineAudioQuality("auto")).toBe("low");
    expect(parseOfflineAudioQuality("high")).toBe("high");
    expect(parseOfflineImageMaxWidth(null)).toBe(960);
    expect(parseOfflineImageMaxWidth("320")).toBe(960);
    expect(parseOfflineImageMaxWidth("640")).toBe(640);
    expect(parseOfflineImageMaxWidth("1600")).toBe(1600);
  });

  it("persists offline audio and artwork quality independently", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    storeOfflineAudioQuality("high", storage);
    storeOfflineImageMaxWidth(1600, storage);
    expect(storedOfflineAudioQuality(storage)).toBe("high");
    expect(storedOfflineImageMaxWidth(storage)).toBe(1600);
  });
});

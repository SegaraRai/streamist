import { describe, expect, it } from "vite-plus/test";

import {
  parsePlaybackQuality,
  storedPlaybackQuality,
  storePlaybackQuality,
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

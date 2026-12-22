import { describe, expect, it } from "vite-plus/test";

import { isVerticalSwipe } from "./swipe.ts";

describe("vertical playback gestures", () => {
  it("accepts deliberate swipes in the requested direction", () => {
    expect(isVerticalSwipe(100, 100, 105, 180, "down", 72)).toBe(true);
    expect(isVerticalSwipe(100, 180, 95, 100, "up", 64)).toBe(true);
  });

  it("rejects short, horizontal, and opposite-direction movement", () => {
    expect(isVerticalSwipe(100, 100, 100, 150, "down", 72)).toBe(false);
    expect(isVerticalSwipe(100, 100, 180, 175, "down", 72)).toBe(false);
    expect(isVerticalSwipe(100, 100, 100, 180, "up", 64)).toBe(false);
  });
});

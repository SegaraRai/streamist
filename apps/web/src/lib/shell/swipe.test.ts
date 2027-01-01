import { describe, expect, it } from "vite-plus/test";

import { isVerticalSwipe, swipeAxis } from "./swipe.ts";

describe("the axis of a swipe", () => {
  it("is open until the finger has moved 6px", () => {
    expect(swipeAxis(0, 0)).toBeNull();
    expect(swipeAxis(-5, 5)).toBeNull();
    expect(swipeAxis(-6, 0)).toBe("horizontal");
    expect(swipeAxis(0, -6)).toBe("vertical");
  });

  it("is vertical for a diagonal", () => {
    expect(swipeAxis(20, 20)).toBe("vertical");
    expect(swipeAxis(24, -20)).toBe("horizontal");
  });
});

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

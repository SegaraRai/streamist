import { describe, expect, it } from "vite-plus/test";

import { runPlaybackViewTransition } from "./playback-view-transition.ts";

describe("playback view transitions", () => {
  it("runs navigation once when the View Transition API is unavailable", async () => {
    let updates = 0;
    await runPlaybackViewTransition(async () => {
      updates += 1;
    });
    expect(updates).toBe(1);
  });
});

import { describe, expect, it } from "vite-plus/test";

import { playlistDropPosition } from "./playlist-order.ts";

describe("playlist drag ordering", () => {
  it("places a dragged track before the row's midpoint", () => {
    expect(playlistDropPosition("track-c", "track-a", "before")).toEqual({
      beforeId: "track-a",
    });
  });

  it("places a dragged track after the row's midpoint", () => {
    expect(playlistDropPosition("track-a", "track-c", "after")).toEqual({
      afterId: "track-c",
    });
  });

  it("ignores drops on the dragged track", () => {
    expect(playlistDropPosition("track-a", "track-a", "before")).toBeNull();
  });
});

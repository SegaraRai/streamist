import { describe, expect, it } from "vite-plus/test";

import { transitionPlaybackPresentation } from "./playback-presentation.ts";

describe("playback presentation transitions", () => {
  it("keeps exactly one requested presentation mode active", () => {
    expect(
      transitionPlaybackPresentation("desktop-panel", { type: "show", mode: "expanded" }),
    ).toBe("expanded");
    expect(
      transitionPlaybackPresentation("expanded", { type: "show", mode: "desktop-panel" }),
    ).toBe("desktop-panel");
  });

  it("toggles panel and expanded modes back to compact", () => {
    expect(
      transitionPlaybackPresentation("compact", { type: "toggle", mode: "desktop-panel" }),
    ).toBe("desktop-panel");
    expect(
      transitionPlaybackPresentation("desktop-panel", {
        type: "toggle",
        mode: "desktop-panel",
      }),
    ).toBe("compact");
    expect(transitionPlaybackPresentation("expanded", { type: "toggle", mode: "expanded" })).toBe(
      "compact",
    );
  });

  it("always collapses to the compact surface", () => {
    expect(transitionPlaybackPresentation("desktop-panel", { type: "collapse" })).toBe("compact");
    expect(transitionPlaybackPresentation("expanded", { type: "collapse" })).toBe("compact");
  });
});

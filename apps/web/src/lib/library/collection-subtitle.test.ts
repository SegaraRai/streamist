import { describe, expect, it } from "vite-plus/test";

import { collectionSubtitleParts, localizedTrackSubtitle } from "./collection-subtitle";

describe("collection subtitle links", () => {
  it("keeps the year outside the linked label", () => {
    expect(collectionSubtitleParts("Nacre · 2026")).toEqual({
      label: "Nacre",
      metadata: " · 2026",
    });
  });

  it("keeps metadata following the year outside the linked label", () => {
    expect(collectionSubtitleParts("Blue Meridian Ensemble · 2026 · 3 discs")).toEqual({
      label: "Blue Meridian Ensemble",
      metadata: " · 2026 · 3 discs",
    });
  });

  it("does not split non-year metadata", () => {
    expect(collectionSubtitleParts("240 tracks · stress fixture")).toEqual({
      label: "240 tracks · stress fixture",
      metadata: "",
    });
  });
});

it("localizes track counts without losing playlist metadata", () => {
  expect(localizedTrackSubtitle("12345 tracks · 17 min", "12,345曲")).toBe("12,345曲 · 17 min");
  expect(localizedTrackSubtitle("1 track", "1曲")).toBe("1曲");
  expect(localizedTrackSubtitle("Live recordings", "2曲")).toBe("Live recordings");
});

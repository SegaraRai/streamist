import { describe, expect, it } from "vite-plus/test";

import {
  placeholderArtworkAccent,
  placeholderArtworkDataUri,
  type PlaceholderArtworkKind,
} from "./placeholder-artwork.ts";

describe("placeholder artwork", () => {
  it.each<PlaceholderArtworkKind>(["account", "album", "artist", "playlist"])(
    "creates a deterministic SVG data URI for %s",
    (kind) => {
      const first = placeholderArtworkDataUri(kind, "entity-1");
      expect(first).toBe(placeholderArtworkDataUri(kind, "entity-1"));
      expect(decodeURIComponent(first)).toContain("<svg");
      expect(decodeURIComponent(first)).toContain(placeholderArtworkAccent("entity-1"));
    },
  );

  it("keeps entity-specific SVG variants", () => {
    const values = (["account", "album", "artist", "playlist"] as const).map((kind) =>
      placeholderArtworkDataUri(kind, "entity-1"),
    );
    expect(new Set(values).size).toBe(4);
  });

  it.each<PlaceholderArtworkKind>(["account", "album", "artist", "playlist"])(
    "renders %s without embedding text, user input or remote resources",
    (kind) => {
      const svg = decodeURIComponent(placeholderArtworkDataUri(kind, "<script>invalid</script>"));
      expect(svg).not.toMatch(/<text|script|<filter|href=|invalid/u);
      expect(svg).toContain('viewBox="0 0 256 256"');
      const designs = new Set(
        Array.from({ length: 32 }, (_, i) => placeholderArtworkDataUri(kind, String(i))),
      );
      expect(designs.size).toBeGreaterThan(20);
    },
  );

  it("derives a stable, varied sRGB accent from the entity ID", () => {
    expect(placeholderArtworkAccent("album-1")).toBe(placeholderArtworkAccent("album-1"));
    expect(placeholderArtworkAccent("album-1")).toMatch(/^#[\da-f]{6}$/u);
    expect(
      new Set(Array.from({ length: 12 }, (_, index) => placeholderArtworkAccent(`album-${index}`)))
        .size,
    ).toBeGreaterThan(8);
  });
});

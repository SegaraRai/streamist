import { describe, expect, it } from "vite-plus/test";

import { ambientPaletteStyle, artworkGlowColor, paletteBackdrop } from "./visual-palette";

describe("ambient artwork palettes", () => {
  it("uses an image's dominant color for compact header glow", () => {
    expect(artworkGlowColor("#0444a7", { dominant: "#fcc506" })).toBe("#fcc506");
  });

  it("keeps the resolved placeholder accent when there is no image palette", () => {
    expect(artworkGlowColor("#84ccaf")).toBe("#84ccaf");
  });

  it("uses extracted image colors and spatial swatches", () => {
    const style = ambientPaletteStyle({
      accent: "#84ccaf",
      seed: "album:a1",
      palette: {
        dominant: "#102030",
        accent: "#e06070",
        swatches: [
          { hex: "#102030", population: 0.7, x: 0.2, y: 0.3, chroma: 0.04 },
          { hex: "#e06070", population: 0.3, x: 0.8, y: 0.6, chroma: 0.2 },
        ],
      },
    });

    expect(style).toContain("--visual-dominant:#102030");
    expect(style).toContain("--visual-accent:#e06070");
    expect(style).toContain("--visual-swatch-1:#102030");
    expect(style).toContain("--visual-swatch-1-x:20%");
  });

  it("creates a stable complete palette for placeholders", () => {
    const first = ambientPaletteStyle({ accent: "#84ccaf", seed: "artist:r1" });
    const second = ambientPaletteStyle({ accent: "#84ccaf", seed: "artist:r1" });

    expect(first).toBe(second);
    expect(first).toContain("--visual-dominant:");
    expect(first).toContain("--visual-swatch-3:");
    expect(first).toContain("--visual-swatch-3-y:");
  });
});

describe("palette backdrops", () => {
  it("lays smaller areas of color over larger ones, and the dominant color under all", () => {
    const backdrop = paletteBackdrop({
      dominant: "#102030",
      swatches: [
        { hex: "#111111", population: 0.6, x: 0.5, y: 0.5, chroma: 0 },
        { hex: "#ff0000", population: 0.1, x: 0.25, y: 0.75, chroma: 0.2 },
      ],
    });
    expect(backdrop.indexOf("25% 75%, #ff0000")).toBeLessThan(backdrop.indexOf("#111111"));
    expect(backdrop.endsWith("linear-gradient(#102030, #102030)")).toBe(true);
  });

  it("is the dominant color alone without swatches", () => {
    expect(paletteBackdrop({ dominant: "#102030" })).toBe("linear-gradient(#102030, #102030)");
  });
});

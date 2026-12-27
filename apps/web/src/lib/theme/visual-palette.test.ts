import { describe, expect, it } from "vite-plus/test";

import { ambientPaletteStyle, paletteBackdrop } from "./visual-palette.ts";

describe("ambient artwork palettes", () => {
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

  it("interpolates toward the target artwork palette during a swipe", () => {
    const palette = (hex: string, x: number) => ({
      dominant: hex,
      accent: hex,
      swatches: [0, 1, 2].map(() => ({ hex, population: 0.3, x, y: 0.5, chroma: 0.1 })),
    });
    const from = { accent: "#000000", seed: "a", palette: palette("#000000", 0.2) };
    const to = { accent: "#ffffff", seed: "b", palette: palette("#ffffff", 0.8) };

    const half = ambientPaletteStyle(from, { options: to, amount: 0.5 });
    expect(half).toContain("--visual-dominant:#808080");
    expect(half).toContain("--visual-swatch-1-x:50%");
    expect(ambientPaletteStyle(from, { options: to, amount: 1 })).toBe(ambientPaletteStyle(to));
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
  it("lays vivid swatches over neutral ones on top of a directional oklab base", () => {
    const backdrop = paletteBackdrop({
      dominant: "#102030",
      swatches: [
        { hex: "#111111", population: 0.6, x: 0.5, y: 0.5, chroma: 0 },
        { hex: "#ff0000", population: 0.1, x: 0.25, y: 0.75, chroma: 0.2 },
      ],
    });
    expect(backdrop.indexOf("at -14% 114%, color-mix(in oklab, #ff0000")).toBeGreaterThan(-1);
    expect(backdrop.indexOf("#ff0000")).toBeLessThan(backdrop.indexOf("#111111"));
    expect(backdrop.endsWith("linear-gradient(225deg in oklab, #111111 22%, #ff0000 78%)")).toBe(
      true,
    );
  });

  it("returns a solid dominant-color gradient when no swatches are present", () => {
    expect(paletteBackdrop({ dominant: "#102030" })).toBe("linear-gradient(#102030, #102030)");
  });

  it("falls back to the dominant color when only a single swatch is present", () => {
    const backdrop = paletteBackdrop({
      dominant: "#102030",
      swatches: [{ hex: "#203040", population: 0.8, x: 0.5, y: 0.5, chroma: 0.05 }],
    });
    expect(backdrop.endsWith("linear-gradient(#102030, #102030)")).toBe(true);
  });
});

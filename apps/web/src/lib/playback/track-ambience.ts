import type { Track } from "@streamist/client";

import { placeholderArtworkAccent } from "#lib/theme/placeholder-artwork.ts";
import { ambientPaletteStyle, type VisualPaletteOptions } from "#lib/theme/visual-palette.ts";

/** Computes ambient CSS custom properties for `track`, optionally interpolating toward `toward` during a swipe. */
export function trackAmbienceStyle(
  track: Track,
  toward?: { track: Track; amount: number } | null,
): string {
  return ambientPaletteStyle(
    paletteOf(track),
    toward && { options: paletteOf(toward.track), amount: toward.amount },
  );
}

function paletteOf(track: Track): VisualPaletteOptions {
  const id = track.albumId ?? track.id;
  return {
    accent: track.artwork ? track.accent : placeholderArtworkAccent(id),
    palette: track.artwork?.palette,
    seed: id,
  };
}

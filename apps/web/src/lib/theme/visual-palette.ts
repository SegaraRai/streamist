interface PaletteSwatchLike {
  hex: string;
  population: number;
  x: number;
  y: number;
  chroma: number;
}

export interface PaletteLike {
  dominant: string;
  accent: string;
  swatches: PaletteSwatchLike[];
}

interface VisualPaletteOptions {
  accent: string;
  palette?: PaletteLike;
  seed: string;
}

/** A blurred impression of an image from its palette, as a `background-image`. */
export function paletteBackdrop({
  dominant,
  swatches = [],
}: Pick<PaletteLike, "dominant"> & Partial<PaletteLike>): string {
  const base = validHex(dominant) ?? "#808080";
  const blobs = swatches
    .filter((swatch) => validHex(swatch.hex))
    // The first layer is on top: small areas of color go over large ones.
    .toSorted((left, right) => left.population - right.population)
    .map((swatch) => {
      const x = Math.round(swatch.x * 100);
      const y = Math.round(swatch.y * 100);
      const radius = Math.round(35 + Math.sqrt(Math.max(0, swatch.population)) * 60);
      return `radial-gradient(circle at ${x}% ${y}%, ${swatch.hex}, transparent ${radius}%)`;
    });
  return [...blobs, `linear-gradient(${base}, ${base})`].join(", ");
}

const fallbackAccents = ["#5b8def", "#e879a9", "#f2b45b", "#53c7a2", "#9a7bea"] as const;

export function artworkGlowColor(accent: string, palette?: Pick<PaletteLike, "dominant">): string {
  return validHex(palette?.dominant) ?? accent;
}

export function ambientPaletteStyle({ accent, palette, seed }: VisualPaletteOptions): string {
  const resolvedAccent = validHex(palette?.accent) ?? validHex(accent) ?? "#84ccaf";
  const dominant = validHex(palette?.dominant) ?? mixHex(resolvedAccent, "#080b10", 0.82);
  const swatches = palette?.swatches
    .filter((swatch) => validHex(swatch.hex))
    .toSorted(
      (left, right) =>
        right.population * (0.7 + right.chroma) - left.population * (0.7 + left.chroma),
    )
    .slice(0, 3);
  const fallback = syntheticSwatches(resolvedAccent, seed);
  const selected = [0, 1, 2].map((index) => swatches?.[index] ?? fallback[index]);

  return [
    `--visual-dominant:${dominant}`,
    `--visual-accent:${resolvedAccent}`,
    ...selected.flatMap((swatch, index) => [
      `--visual-swatch-${index + 1}:${swatch.hex}`,
      `--visual-swatch-${index + 1}-x:${Math.round(swatch.x * 100)}%`,
      `--visual-swatch-${index + 1}-y:${Math.round(swatch.y * 100)}%`,
    ]),
  ].join(";");
}

function syntheticSwatches(accent: string, seed: string): PaletteSwatchLike[] {
  const value = hash(seed);
  const companion = fallbackAccents[value % fallbackAccents.length];
  return [
    {
      hex: accent,
      population: 0.5,
      x: 0.28 + ((value >>> 4) % 28) / 100,
      y: 0.16 + ((value >>> 9) % 22) / 100,
      chroma: 0.16,
    },
    {
      hex: mixHex(accent, companion, 0.48),
      population: 0.3,
      x: 0.62 + ((value >>> 14) % 22) / 100,
      y: 0.42 + ((value >>> 19) % 30) / 100,
      chroma: 0.13,
    },
    {
      hex: mixHex(accent, "#f8fafc", 0.28),
      population: 0.2,
      x: 0.2 + ((value >>> 24) % 58) / 100,
      y: 0.7,
      chroma: 0.08,
    },
  ];
}

function validHex(value: string | undefined): string | undefined {
  return value && /^#[\da-f]{6}$/iu.test(value) ? value : undefined;
}

function mixHex(left: string, right: string, rightWeight: number): string {
  const leftChannels = channels(left);
  const rightChannels = channels(right);
  return `#${leftChannels
    .map((channel, index) =>
      Math.round(channel * (1 - rightWeight) + rightChannels[index] * rightWeight)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function channels(value: string): number[] {
  return [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
}

function hash(value: string): number {
  let result = 2166136261;
  for (const character of value) {
    result ^= character.codePointAt(0) ?? 0;
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

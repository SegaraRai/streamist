const fallbackAccents = ["#5b8def", "#e879a9", "#f2b45b", "#53c7a2", "#9a7bea"] as const;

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

export interface VisualPaletteOptions {
  accent: string;
  palette?: PaletteLike | undefined;
  seed: string;
}

/** Builds a layered CSS `background-image` gradient approximating an image from its palette. */
export function paletteBackdrop({
  dominant,
  swatches = [],
}: Pick<PaletteLike, "dominant"> & Partial<PaletteLike>): string {
  const base = validHex(dominant) ?? "#808080";
  const valid = swatches.filter((swatch) => validHex(swatch.hex) && swatch.population >= 0.02);

  // Anchor the directional base on the pair of major swatches with the strongest combined spatial
  // separation and lightness contrast so bright and dark poles survive beneath the radial washes.
  const major = valid.slice(0, 5);
  const [largest] = major;
  if (!largest) {
    return `linear-gradient(${base}, ${base})`;
  }
  let pairA = largest;
  let pairB = major[1] ?? largest;
  let bestScore = -1;
  for (const [i, a] of major.entries()) {
    for (const b of major.slice(i + 1)) {
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const lightnessDiff = Math.abs(hexLightness(a.hex) - hexLightness(b.hex));
      const score =
        (dist + 0.22) *
        (0.45 + lightnessDiff * 1.4) *
        Math.sqrt(Math.max(0, a.population * b.population));
      if (score > bestScore) {
        bestScore = score;
        pairA = a;
        pairB = b;
      }
    }
  }
  const angle = Math.round((Math.atan2(pairB.y - pairA.y, pairB.x - pairA.x) * 180) / Math.PI + 90);
  const directionalBase =
    pairA === pairB
      ? `linear-gradient(${base}, ${base})`
      : `linear-gradient(${angle}deg in oklab, ${pairA.hex} 22%, ${pairB.hex} 78%)`;

  // Pick up to 5 impactful swatches by area and chroma, skipping near-duplicate overlays.
  const ranked = valid.toSorted(
    (left, right) =>
      right.population * (0.65 + right.chroma * 3.5) - left.population * (0.65 + left.chroma * 3.5),
  );
  const picked: PaletteSwatchLike[] = [];
  for (const swatch of ranked) {
    if (picked.length >= 5) {
      break;
    }
    const redundant = picked.some(
      (existing) =>
        Math.hypot(existing.x - swatch.x, existing.y - swatch.y) < 0.14 &&
        Math.abs(hexLightness(existing.hex) - hexLightness(swatch.hex)) < 0.18,
    );
    if (!redundant) {
      picked.push(swatch);
    }
  }

  // Higher-chroma accents sit above larger neutral washes, with centroids pushed outward past the
  // edges and tighter radii so each artwork keeps a distinct composition instead of center haze.
  const layers = picked
    .toSorted((left, right) => right.chroma - left.chroma || left.population - right.population)
    .map((swatch) => {
      const cx = expandFromCenter(swatch.x, 1.42);
      const cy = expandFromCenter(swatch.y, 1.42);
      const x = Math.round((0.5 + (cx - 0.5) * 1.8) * 100);
      const y = Math.round((0.5 + (cy - 0.5) * 1.8) * 100);
      const popRoot = Math.sqrt(Math.max(0, swatch.population));
      const rx = Math.round((44 + popRoot * 44) * 0.88);
      const ry = Math.round((42 + popRoot * 40) * 0.88);
      const chromaBoost = Math.min(18, swatch.chroma * 90);
      const peak = Math.round(Math.min(96, 44 + popRoot * 52 + chromaBoost));
      const mid = Math.round(peak * 0.56);
      const soft = Math.round(peak * 0.16);
      return `radial-gradient(${rx}% ${ry}% at ${x}% ${y}%, color-mix(in oklab, ${swatch.hex} ${peak}%, transparent) 0%, color-mix(in oklab, ${swatch.hex} ${mid}%, transparent) 38%, color-mix(in oklab, ${swatch.hex} ${soft}%, transparent) 70%, transparent 100%)`;
    });

  return [...layers, directionalBase].join(", ");
}

/** Ambient colors for when there is no artwork to take them from: the accent color of the theme. */
export const accentAmbienceStyle =
  "--visual-dominant:color-mix(in oklab, var(--accent) 50%, var(--canvas));--visual-accent:var(--accent)";

/**
 * Serializes ambient palette CSS custom properties (`--visual-*`) consumed by `ambient-*`
 * utilities. When `toward` is provided, linearly interpolates colors and swatch positions by
 * `toward.amount` (0 to 1) during track swipe transitions.
 */
export function ambientPaletteStyle(
  options: VisualPaletteOptions,
  toward?: {
    options: VisualPaletteOptions;
    amount: number;
  } | null,
): string {
  const from = ambientColors(options);
  const to = toward ? ambientColors(toward.options) : from;
  const amount = toward?.amount ?? 0;
  const color = (left: string, right: string) => (amount ? mixHex(left, right, amount) : left);
  const place = (left: number, right: number) =>
    `${Math.round((left + (right - left) * amount) * 100)}%`;

  return [
    `--visual-dominant:${color(from.dominant, to.dominant)}`,
    `--visual-accent:${color(from.accent, to.accent)}`,
    ...from.swatches.flatMap((swatch, index) => {
      const other = to.swatches[index] ?? swatch;
      return [
        `--visual-swatch-${index + 1}:${color(swatch.hex, other.hex)}`,
        `--visual-swatch-${index + 1}-x:${place(swatch.x, other.x)}`,
        `--visual-swatch-${index + 1}-y:${place(swatch.y, other.y)}`,
      ];
    }),
  ].join(";");
}

function ambientColors({ accent, palette, seed }: VisualPaletteOptions): PaletteLike {
  const resolvedAccent = validHex(palette?.accent) ?? validHex(accent) ?? "#84ccaf";
  const swatches = palette?.swatches
    .filter((swatch) => validHex(swatch.hex))
    .toSorted(
      (left, right) =>
        right.population * (0.7 + right.chroma) - left.population * (0.7 + left.chroma),
    )
    .slice(0, 3);
  return {
    dominant: validHex(palette?.dominant) ?? mixHex(resolvedAccent, "#080b10", 0.82),
    accent: resolvedAccent,
    swatches: syntheticSwatches(resolvedAccent, seed).map(
      (fallback, index) => swatches?.[index] ?? fallback,
    ),
  };
}

function syntheticSwatches(accent: string, seed: string): PaletteSwatchLike[] {
  const value = hash(seed);
  const companion = fallbackAccents[value % fallbackAccents.length]!;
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
      Math.round(channel * (1 - rightWeight) + rightChannels[index]! * rightWeight)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function channels(value: string): [number, number, number] {
  const channel = (offset: number) => Number.parseInt(value.slice(offset, offset + 2), 16);
  return [channel(1), channel(3), channel(5)];
}

function hexLightness(value: string): number {
  const [r, g, b] = channels(value);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function expandFromCenter(coord: number, factor: number): number {
  return Math.max(0, Math.min(1, 0.5 + (coord - 0.5) * factor));
}

function hash(value: string): number {
  let result = 2166136261;
  for (const character of value) {
    result ^= character.codePointAt(0) ?? 0;
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

const HEX_COLOR = /^#[\da-f]{6}$/i;

// Derived accent text must stay readable even on raised surfaces, not only on the base canvas.
const lightTextBackground = "#eceff3";
const darkTextBackground = "#222221";

type Srgb = { r: number; g: number; b: number };

type LinearRgb = { r: number; g: number; b: number };

type Oklch = { l: number; c: number; h: number };

type ResolvedTheme = "light" | "dark";

export type AccentVariables = {
  accent: string;
  ink: string;
  text: string;
};

export function parseAccentColor(value: unknown): string | null {
  return typeof value === "string" && HEX_COLOR.test(value) ? value.toLowerCase() : null;
}

function hexToRgb(hex: string): Srgb {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

function srgbToLinear(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value: number): number {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function linearRgbToOklch({ r, g, b }: LinearRgb): Oklch {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const lightness = Math.cbrt(l);
  const middle = Math.cbrt(m);
  const short = Math.cbrt(s);
  const labA = 1.9779984951 * lightness - 2.428592205 * middle + 0.4505937099 * short;
  const labB = 0.0259040371 * lightness + 0.7827717662 * middle - 0.808675766 * short;
  return {
    l: 0.2104542553 * lightness + 0.793617785 * middle - 0.0040720468 * short,
    c: Math.hypot(labA, labB),
    h: Math.atan2(labB, labA),
  };
}

function hexToOklch(hex: string): Oklch {
  const rgb = hexToRgb(hex);
  return linearRgbToOklch({
    r: srgbToLinear(rgb.r),
    g: srgbToLinear(rgb.g),
    b: srgbToLinear(rgb.b),
  });
}

function oklchToLinearRgb({ l, c, h }: Oklch): LinearRgb {
  const labA = c * Math.cos(h);
  const labB = c * Math.sin(h);
  const lightness = l + 0.3963377774 * labA + 0.2158037573 * labB;
  const middle = l - 0.1055613458 * labA - 0.0638541728 * labB;
  const short = l - 0.0894841775 * labA - 1.291485548 * labB;
  const lightnessCubed = lightness ** 3;
  const middleCubed = middle ** 3;
  const shortCubed = short ** 3;
  return {
    r: 4.0767416621 * lightnessCubed - 3.3077115913 * middleCubed + 0.2309699292 * shortCubed,
    g: -1.2684380046 * lightnessCubed + 2.6097574011 * middleCubed - 0.3413193965 * shortCubed,
    b: -0.0041960863 * lightnessCubed - 0.7034186147 * middleCubed + 1.707614701 * shortCubed,
  };
}

function inSrgbGamut(rgb: LinearRgb): boolean {
  return Object.values(rgb).every((channel) => channel >= -1e-7 && channel <= 1.0000001);
}

function oklchToHex(oklch: Oklch): string {
  let lowChroma = 0;
  let highChroma = oklch.c;
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const chroma = (lowChroma + highChroma) / 2;
    if (inSrgbGamut(oklchToLinearRgb({ ...oklch, c: chroma }))) {
      lowChroma = chroma;
    } else {
      highChroma = chroma;
    }
  }
  const rgb = oklchToLinearRgb({ ...oklch, c: lowChroma });
  return `#${[rgb.r, rgb.g, rgb.b]
    .map((channel) =>
      Math.round(Math.min(1, Math.max(0, linearToSrgb(channel))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function accentInk(accent: string): string {
  const darkInk = "#07111f";
  const lightInk = "#ffffff";
  return contrastRatio(accent, darkInk) >= contrastRatio(accent, lightInk) ? darkInk : lightInk;
}

function accentText(accent: string, theme: ResolvedTheme): string {
  const background = theme === "light" ? lightTextBackground : darkTextBackground;
  if (contrastRatio(accent, background) >= 4.5) {
    return accent;
  }

  const oklch = hexToOklch(accent);
  const darken = theme === "light";
  let lowLightness = darken ? 0 : oklch.l;
  let highLightness = darken ? oklch.l : 1;
  let readable = darken ? "#000000" : "#ffffff";
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const lightness = (lowLightness + highLightness) / 2;
    const candidate = oklchToHex({ ...oklch, l: lightness });
    if (contrastRatio(candidate, background) >= 4.5) {
      readable = candidate;
      if (darken) {
        lowLightness = lightness;
      } else {
        highLightness = lightness;
      }
    } else if (darken) {
      highLightness = lightness;
    } else {
      lowLightness = lightness;
    }
  }
  return readable;
}

export function accentVariables(
  accent: string | null,
  theme: ResolvedTheme,
): AccentVariables | null {
  const parsed = parseAccentColor(accent);
  if (!parsed) {
    return null;
  }
  return {
    accent: parsed,
    ink: accentInk(parsed),
    text: accentText(parsed, theme),
  };
}

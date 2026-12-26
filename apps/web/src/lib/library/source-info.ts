import type { SourceAudioInfo, SourceImageInfo } from "@streamist/core/library";

const COLOR_SPACE_LABELS: Record<string, string> = {
  srgb: "sRGB",
  "display-p3": "Display P3",
  "adobe-rgb": "Adobe RGB",
  bt2020: "BT.2020",
  cmyk: "CMYK",
  gray: "Gray",
  icc: "ICC",
};

/** Formats original audio technical specs, e.g. `FLAC · 44.1 kHz · 16-bit · 2ch · 920 kbps`. */
export function formatSourceAudioInfo(info: SourceAudioInfo): string {
  const khz =
    info.sampleRate % 1_000 === 0
      ? `${String(info.sampleRate / 1_000)} kHz`
      : `${(info.sampleRate / 1_000).toFixed(1)} kHz`;
  return [
    info.codec.toUpperCase(),
    khz,
    info.bitDepth ? `${String(info.bitDepth)}-bit` : null,
    `${String(info.channels)}ch`,
    info.bitrateKbps ? `${String(info.bitrateKbps)} kbps` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Formats original image technical specs, e.g. `PNG · 16-bit · RGBA · Display P3`. */
export function formatSourceImageInfo(info: SourceImageInfo): string {
  return [
    info.format.toUpperCase(),
    `${String(info.bitDepth)}-bit`,
    info.colorFormat.toUpperCase(),
    COLOR_SPACE_LABELS[info.colorSpace] ?? info.colorSpace,
  ].join(" · ");
}

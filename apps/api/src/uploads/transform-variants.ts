import {
  extensionForFormat,
  DEFAULT_AUDIO_PRESETS,
  DEFAULT_IMAGE_PRESET,
  planCueFileTrackRanges,
  type CueFile,
} from "@streamist/core";

import { uuidV7 } from "../utils.ts";

function singleTrack(filename: string): ReturnType<typeof planCueFileTrackRanges> {
  return [
    {
      track: {
        number: 0,
        type: "AUDIO",
        title: filename.replace(/\.[^.]+$/u, ""),
        performer: "Unknown Artist",
        songwriter: null,
        isrc: null,
        flags: [],
        pregapFrames: null,
        postgapFrames: null,
        indexes: [],
        rems: [],
      },
      startFrame: 0,
      endFrame: null,
      prependSilenceFrames: 0,
      appendSilenceFrames: 0,
    },
  ];
}

export function planUploadTracks(
  userId: string,
  filename: string,
  cueFile?: CueFile,
  performer?: string | null,
) {
  const ranges = cueFile ? planCueFileTrackRanges(cueFile) : singleTrack(filename);
  return ranges.map(({ track, ...range }) => {
    const id = uuidV7();
    const cueRange = cueFile
      ? {
          trackNumber: track.number,
          timeBase: 75 as const,
          ...range,
        }
      : null;
    const variants = DEFAULT_AUDIO_PRESETS.map((preset) => ({
      artifactId: uuidV7(),
      variantId: uuidV7(),
      destinationObjectKey: `users/${userId}/tracks/${id}/${preset.format}-${String(preset.bitrateKbps)}.${extensionForFormat(preset.format)}`,
      optional: false,
      spec: {
        ...preset,
        cueRange,
      },
    }));
    return {
      id,
      track,
      artistName: track.performer ?? performer ?? "Unknown Artist",
      durationMs:
        range.endFrame === null ? 0 : Math.round(((range.endFrame - range.startFrame) * 1000) / 75),
      variants,
      artifactIds: variants.map(({ artifactId }) => artifactId),
    };
  });
}

export function planImageVariants(
  userId: string,
  imageId: string,
  source: "input" | "embedded_artwork",
) {
  const { widths, ...preset } = DEFAULT_IMAGE_PRESET;
  return widths.map((width) => ({
    artifactId: uuidV7(),
    variantId: uuidV7(),
    destinationObjectKey: `users/${userId}/images/${imageId}/${String(width)}.${extensionForFormat(preset.format)}`,
    optional: source === "embedded_artwork",
    spec: {
      ...preset,
      source,
      width,
      height: width,
    },
  }));
}

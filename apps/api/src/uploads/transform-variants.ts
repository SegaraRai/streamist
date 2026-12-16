import {
  DEFAULT_AUDIO_PRESETS,
  DEFAULT_IMAGE_PRESET,
  LIMITS,
  extensionForFormat,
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
  picture = 0,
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
      picture,
      width,
      height: width,
    },
  }));
}

/**
 * Room for the pictures an audio file may embed: each is stored as an original of its own, beside
 * its audio file, and rendered like an uploaded image. A file holds fewer, so most are discarded.
 */
export function planEmbeddedPictures(userId: string, sourceId: string) {
  return Array.from({ length: LIMITS.embeddedPictures }, (_, picture) => {
    const imageId = uuidV7();
    const sourceFileId = uuidV7();
    const original = {
      artifactId: uuidV7(),
      variantId: uuidV7(),
      destinationObjectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
      optional: true,
      spec: {
        kind: "picture" as const,
        picture,
      },
    };
    const renditions = planImageVariants(userId, imageId, "embedded_artwork", picture);
    return {
      plan: {
        picture,
        imageId,
        sourceFileId,
        artifactIds: [original, ...renditions].map(({ artifactId }) => artifactId),
      },
      artifacts: [original, ...renditions],
    };
  });
}

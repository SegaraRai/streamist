export const OPUS_WEBM_MEDIA_TYPE = "audio/webm; codecs=opus";
export const AAC_MP4_MEDIA_TYPE = "audio/mp4; codecs=mp4a.40.2";
export const FLAC_MEDIA_TYPE = "audio/flac; codecs=flac";

/**
 * How whoever stores an object in the media bucket has it cached: its key never gets other bytes.
 * The transcoder sends the same.
 */
export const MEDIA_CACHE_CONTROL = "private, max-age=14400, immutable";

export type EncodedAudioFormat = "opus" | "aac" | "flac";

/** The formats that images are rendered in. */
export const ENCODED_IMAGE_FORMATS = ["avif", "webp", "jpeg", "png"] as const;

type EncodedFormat = EncodedAudioFormat | (typeof ENCODED_IMAGE_FORMATS)[number];

const encodedFormats = {
  opus: {
    mediaType: OPUS_WEBM_MEDIA_TYPE,
    extension: "weba",
  },
  aac: {
    mediaType: AAC_MP4_MEDIA_TYPE,
    extension: "m4a",
  },
  flac: {
    mediaType: FLAC_MEDIA_TYPE,
    extension: "flac",
  },
  avif: {
    mediaType: "image/avif",
    extension: "avif",
  },
  webp: {
    mediaType: "image/webp",
    extension: "webp",
  },
  jpeg: {
    mediaType: "image/jpeg",
    extension: "jpeg",
  },
  png: {
    mediaType: "image/png",
    extension: "png",
  },
} as const satisfies Record<
  EncodedFormat,
  {
    mediaType: string;
    extension: string;
  }
>;

export function mediaTypeForFormat(format: EncodedFormat): string {
  return encodedFormats[format].mediaType;
}

export function extensionForFormat(format: string): string {
  // Imported libraries can contain formats outside the current encoder set.
  const normalized = format.toLowerCase();
  return Object.hasOwn(encodedFormats, normalized)
    ? encodedFormats[normalized as EncodedFormat].extension
    : normalized.replace(/[^0-9a-z]/gu, "") || "bin";
}

export function audioMediaTypeForObjectKey(objectKey: string): string | undefined {
  const path = objectKey.toLowerCase().split(/[?#]/u, 1)[0] ?? "";
  if (path.endsWith(".weba") || path.endsWith(".webm")) {
    return OPUS_WEBM_MEDIA_TYPE;
  }
  if (path.endsWith(".m4a") || path.endsWith(".mp4")) {
    return AAC_MP4_MEDIA_TYPE;
  }
  if (path.endsWith(".flac")) {
    return FLAC_MEDIA_TYPE;
  }
  return undefined;
}

export function mediaTypeForAudioVariant(
  format: string,
  objectKey: string,
  fallback: string,
): string {
  const fromObjectKey = audioMediaTypeForObjectKey(objectKey);
  if (fromObjectKey) {
    return fromObjectKey;
  }
  if (format === "opus" || format === "aac" || format === "flac") {
    return mediaTypeForFormat(format);
  }
  return fallback;
}

export function isStreamingMediaType(mediaType: string): boolean {
  const normalized = mediaType.toLowerCase().replaceAll(" ", "");
  return (
    normalized === OPUS_WEBM_MEDIA_TYPE.replaceAll(" ", "") ||
    normalized === AAC_MP4_MEDIA_TYPE.replaceAll(" ", "")
  );
}

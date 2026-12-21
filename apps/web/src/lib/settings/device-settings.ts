export const playbackQualityKey = "streamist:device:playback-quality";
export const shortcutsKey = "streamist:device:shortcuts";

export type PlaybackQuality = "auto" | "low" | "high";

export function parsePlaybackQuality(value: string | null): PlaybackQuality {
  return value === "low" || value === "high" ? value : "auto";
}

export function storedPlaybackQuality(storage: Pick<Storage, "getItem"> = localStorage) {
  return parsePlaybackQuality(storage.getItem(playbackQualityKey));
}

export function storePlaybackQuality(
  quality: PlaybackQuality,
  storage: Pick<Storage, "setItem"> = localStorage,
) {
  storage.setItem(playbackQualityKey, quality);
}

/** Shortcuts are single keys, which get in the way of speech input, so they can be turned off. */
export function storedShortcutsEnabled(storage: Pick<Storage, "getItem"> = localStorage): boolean {
  return storage.getItem(shortcutsKey) !== "off";
}

export function storeShortcutsEnabled(
  enabled: boolean,
  storage: Pick<Storage, "setItem"> = localStorage,
) {
  storage.setItem(shortcutsKey, enabled ? "on" : "off");
}

/** Where this device has its imports converted. */
export type ConversionPlace = "cloud" | "local";

export const conversionKey = "streamist:device:conversion";

export function storedConversionPlace(
  storage: Pick<Storage, "getItem"> = localStorage,
): ConversionPlace {
  return storage.getItem(conversionKey) === "local" ? "local" : "cloud";
}

export function storeConversionPlace(
  place: ConversionPlace,
  storage: Pick<Storage, "setItem"> = localStorage,
) {
  storage.setItem(conversionKey, place);
}

/** Audio quality saved on this device for offline listening. */
export type OfflineAudioQuality = "low" | "high";

export const DEFAULT_OFFLINE_AUDIO_QUALITY = "low" satisfies OfflineAudioQuality;

const offlineAudioQualityKey = "streamist:device:offline-audio-quality";

export function parseOfflineAudioQuality(value: string | null): OfflineAudioQuality {
  return value === "high" ? "high" : "low";
}

export function storedOfflineAudioQuality(
  storage: Pick<Storage, "getItem"> = localStorage,
): OfflineAudioQuality {
  return parseOfflineAudioQuality(storage.getItem(offlineAudioQualityKey));
}

export function storeOfflineAudioQuality(
  quality: OfflineAudioQuality,
  storage: Pick<Storage, "setItem"> = localStorage,
) {
  storage.setItem(offlineAudioQualityKey, quality);
}

/** Maximum artwork width (px) cached offline on this device. */
export const OFFLINE_IMAGE_WIDTHS = [640, 960, 1600] as const;
export type OfflineImageMaxWidth = (typeof OFFLINE_IMAGE_WIDTHS)[number];

export const DEFAULT_OFFLINE_IMAGE_MAX_WIDTH = 960 satisfies OfflineImageMaxWidth;

const offlineImageMaxWidthKey = "streamist:device:offline-image-max-width";

export function parseOfflineImageMaxWidth(value: string | null): OfflineImageMaxWidth {
  const parsed = Number(value);
  return (OFFLINE_IMAGE_WIDTHS as readonly number[]).includes(parsed)
    ? (parsed as OfflineImageMaxWidth)
    : DEFAULT_OFFLINE_IMAGE_MAX_WIDTH;
}

export function storedOfflineImageMaxWidth(
  storage: Pick<Storage, "getItem"> = localStorage,
): OfflineImageMaxWidth {
  return parseOfflineImageMaxWidth(storage.getItem(offlineImageMaxWidthKey));
}

export function storeOfflineImageMaxWidth(
  width: OfflineImageMaxWidth,
  storage: Pick<Storage, "setItem"> = localStorage,
) {
  storage.setItem(offlineImageMaxWidthKey, String(width));
}

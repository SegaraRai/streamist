const playbackQualityKey = "streamist:device:playback-quality";
const shortcutsKey = "streamist:device:shortcuts";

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

const conversionKey = "streamist:device:conversion";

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

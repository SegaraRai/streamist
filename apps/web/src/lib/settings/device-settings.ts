export type PlaybackQuality = "auto" | "low" | "high";

const playbackQualityKey = "streamist:device:playback-quality";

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

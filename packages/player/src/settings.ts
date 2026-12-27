export type PlaybackQuality = "low" | "high";

/** Loudness normalization mode; `auto` uses album loudness when playing in album order. */
export type Normalization = "auto" | "album" | "track" | "off";

/** Per-device playback preferences. */
export interface PlaybackSettings {
  playbackQuality: PlaybackQuality;
  normalization: Normalization;
  /** Whether consecutive tracks transition gaplessly. */
  gapless: boolean;
  /** Local playback volume (0..1), or null until explicitly set. */
  volume: number | null;
  /** Custom device display name shown to other devices, or null until named. */
  deviceName: string | null;
}

export const DEFAULT_PLAYBACK_SETTINGS: PlaybackSettings = {
  playbackQuality: "low",
  normalization: "off",
  gapless: true,
  volume: null,
  deviceName: null,
};

/** Persistence and observation interface for device playback settings. */
export interface PlayerSettings {
  readonly values: PlaybackSettings;
  /** Effective device display name (includes fallback default when `values.deviceName` is null). */
  readonly deviceName: string;
  set<Name extends keyof PlaybackSettings>(name: Name, value: PlaybackSettings[Name]): void;
  /** Subscribes to external settings changes; receives the previous settings snapshot. */
  watch(changed: (previous: PlaybackSettings) => void): () => void;
}

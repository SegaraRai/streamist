export type PlaybackQuality = "auto" | "low" | "high";

/** Whose loudness evens out the volume; `auto` is the album's while an album plays in order. */
export type Normalization = "auto" | "album" | "track" | "off";

/** The settings of a device that its player goes by. */
export interface PlaybackSettings {
  playbackQuality: PlaybackQuality;
  normalization: Normalization;
  /** Whether a track goes straight on into the next one. */
  gapless: boolean;
  /** The volume this device plays at; null until it was set. */
  volume: number | null;
  /** How other devices list this one; null until the account holder names it. */
  deviceName: string | null;
}

export const DEFAULT_PLAYBACK_SETTINGS: PlaybackSettings = {
  playbackQuality: "auto",
  normalization: "off",
  gapless: true,
  volume: null,
  deviceName: null,
};

/** Where the player reads the settings of its device, and keeps what it changes. */
export interface PlayerSettings {
  readonly values: PlaybackSettings;
  /** This device's name, also before it was given one. */
  readonly deviceName: string;
  set<Name extends keyof PlaybackSettings>(name: Name, value: PlaybackSettings[Name]): void;
  /** Calls `changed` with the earlier values when they changed elsewhere. */
  watch(changed: (previous: PlaybackSettings) => void): () => void;
}

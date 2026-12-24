import { panelSizesKey, parsePanelSizes, type PanelSizes } from "#lib/shell/panel-size.ts";
import { parseAccentColor } from "#lib/theme/theme-colors.ts";
import { accentColorStorageKey, colorSchemeStorageKey } from "#lib/theme/theme-constants.ts";
import type { Theme } from "#lib/theme/theme.ts";

/** Maximum artwork width (px) cached offline on this device. */
export const OFFLINE_IMAGE_WIDTHS = [640, 960, 1600] as const;

export type PlaybackQuality = "auto" | "low" | "high";

/** Whose loudness evens out the volume; `auto` is the album's while an album plays in order. */
export type Normalization = "auto" | "album" | "track" | "off";

/** Where this device has its imports converted. */
export type ConversionPlace = "cloud" | "local";

/** Audio quality saved on this device for offline listening. */
export type OfflineAudioQuality = "low" | "high";

export type OfflineImageMaxWidth = (typeof OFFLINE_IMAGE_WIDTHS)[number];

/** What this device remembers for itself, whoever is signed in. */
export interface DeviceSettings {
  theme: Theme;
  /** Null for the default color. */
  accentColor: string | null;
  playbackQuality: PlaybackQuality;
  normalization: Normalization;
  /** Whether a track goes straight on into the next one. */
  gapless: boolean;
  /** Shortcuts are single keys, which get in the way of speech input, so they can be turned off. */
  shortcuts: boolean;
  conversion: ConversionPlace;
  offlineAudioQuality: OfflineAudioQuality;
  offlineImageMaxWidth: OfflineImageMaxWidth;
  imageView: "grid" | "list";
  panelSizes: PanelSizes;
  /** How other devices list this one; null until the account holder names it. */
  deviceName: string | null;
  /** The volume this device plays at; null until it was set. */
  volume: number | null;
}

interface Setting<T> {
  /** Its localStorage key. */
  key: string;
  /** Reads what is stored; anything absent or unknown is the default. */
  parse: (stored: string | null) => T;
  /** What to store, or null to store nothing. */
  format: (value: T) => string | null;
  /** Kept per account, where a page can belong to one of several. */
  scoped?: true;
}

function oneOf<const T extends string>(values: readonly T[], fallback: T) {
  return {
    parse: (stored: string | null): T => values.find((value) => value === stored) ?? fallback,
    format: (value: T): string => value,
  };
}

/** Every device setting: where it is stored and how it reads. */
export const deviceSettings: {
  readonly [Name in keyof DeviceSettings]: Setting<DeviceSettings[Name]>;
} = {
  theme: {
    key: colorSchemeStorageKey,
    ...oneOf(["system", "light", "dark"], "system"),
  },
  accentColor: {
    key: accentColorStorageKey,
    parse: parseAccentColor,
    format: (value) => value,
  },
  playbackQuality: {
    key: "streamist:device:playback-quality",
    ...oneOf(["auto", "low", "high"], "auto"),
  },
  normalization: {
    key: "streamist:device:normalization",
    ...oneOf(["auto", "album", "track", "off"], "off"),
  },
  gapless: {
    key: "streamist:device:gapless",
    parse: (stored) => stored !== "off",
    format: (value) => (value ? "on" : "off"),
  },
  shortcuts: {
    key: "streamist:device:shortcuts",
    parse: (stored) => stored !== "off",
    format: (value) => (value ? "on" : "off"),
  },
  conversion: { key: "streamist:device:conversion", ...oneOf(["cloud", "local"], "cloud") },
  offlineAudioQuality: {
    key: "streamist:device:offline-audio-quality",
    ...oneOf(["low", "high"], "low"),
  },
  offlineImageMaxWidth: {
    key: "streamist:device:offline-image-max-width",
    parse: (stored) => OFFLINE_IMAGE_WIDTHS.find((width) => String(width) === stored) ?? 960,
    format: String,
  },
  imageView: { key: "streamist:image-view", ...oneOf(["grid", "list"], "grid") },
  panelSizes: {
    key: panelSizesKey,
    parse: parsePanelSizes,
    format: (value) => JSON.stringify(value),
  },
  deviceName: {
    key: "streamist:playback-device-name",
    parse: (stored) => stored?.trim().slice(0, 80) || null,
    format: (value) => value,
    scoped: true,
  },
  volume: {
    key: "streamist:device:volume",
    parse: (stored) => {
      const volume = stored ? Number(stored) : Number.NaN;
      return volume >= 0 && volume <= 1 ? volume : null;
    },
    format: (value) => (value === null ? null : String(value)),
  },
};

const names = Object.keys(deviceSettings) as (keyof DeviceSettings)[];

function settingsFrom(stored: (name: keyof DeviceSettings) => string | null): DeviceSettings {
  return Object.fromEntries(
    names.map((name) => [name, deviceSettings[name].parse(stored(name))]),
  ) as unknown as DeviceSettings;
}

export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = settingsFrom(() => null);

/** Reads the settings from storage; `keyOf` gives the key of an account's own setting. */
export function readDeviceSettings(
  storage: Pick<Storage, "getItem">,
  keyOf: (key: string) => string,
): DeviceSettings {
  return settingsFrom((name) => {
    const { key, scoped } = deviceSettings[name];
    return storage.getItem(scoped ? keyOf(key) : key);
  });
}

function formatted<Name extends keyof DeviceSettings>(settings: DeviceSettings, name: Name) {
  return deviceSettings[name].format(settings[name]);
}

/** The settings as their cookie tells them to the server: those that differ from the default. */
export function formatDeviceSettings(settings: DeviceSettings): string {
  return JSON.stringify(
    Object.fromEntries(
      names.flatMap((name) => {
        const value = formatted(settings, name);
        return value === null || value === formatted(DEFAULT_DEVICE_SETTINGS, name)
          ? []
          : [[name, value]];
      }),
    ),
  );
}

/** Reads that cookie, which a browser may have changed or cut off. */
export function parseDeviceSettings(cookie: string | null | undefined): DeviceSettings {
  let stored: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(cookie ?? "{}");
    if (value && typeof value === "object") {
      stored = value as Record<string, unknown>;
    }
  } catch {
    // The page then renders with the defaults and corrects itself once it runs.
  }
  return settingsFrom((name) => {
    const value = stored[name];
    return typeof value === "string" ? value : null;
  });
}

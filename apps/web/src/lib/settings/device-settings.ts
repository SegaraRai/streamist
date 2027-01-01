import { clipLine, DEVICE_NAME_MAX_LENGTH } from "@streamist/core/text";
import type { PlaybackSettings } from "@streamist/player";

import {
  ALBUM_PAGE_ORDERS,
  PLAYLIST_PAGE_ORDERS,
  type PageOrders,
} from "#lib/library/list-order.ts";
import { panelSizesKey, parsePanelSizes, type PanelSizes } from "#lib/shell/panel-size.ts";
import { parseAccentColor } from "#lib/theme/theme-colors.ts";
import { accentColorStorageKey, colorSchemeStorageKey } from "#lib/theme/theme-constants.ts";
import type { Theme } from "#lib/theme/theme.ts";

/** Maximum artwork width (px) cached offline on this device. */
export const OFFLINE_IMAGE_WIDTHS = [640, 960, 1600] as const;

/** Target environment for media import conversion (`"cloud"` or `"local"`). */
export type ConversionPlace = "cloud" | "local";

/** Audio quality saved on this device for offline listening. */
export type OfflineAudioQuality = "low" | "high";

export type OfflineImageMaxWidth = (typeof OFFLINE_IMAGE_WIDTHS)[number];

/** Device-local preferences persisted independently of the signed-in account (unless scoped). */
export interface DeviceSettings extends PlaybackSettings, PageOrders {
  theme: Theme;
  /** Custom hex accent color, or null for the default accent. */
  accentColor: string | null;
  /** Enables single-key keyboard shortcuts (can be disabled to avoid conflicts with speech input). */
  shortcuts: boolean;
  conversion: ConversionPlace;
  offlineAudioQuality: OfflineAudioQuality;
  offlineImageMaxWidth: OfflineImageMaxWidth;
  imageView: "grid" | "list";
  panelSizes: PanelSizes;
  /** Whether the browser navigation shows the native app download link. */
  appLink: boolean;
}

interface Setting<T> {
  /** Storage key in localStorage. */
  key: string;
  /** Parses the stored string, returning the default for null or invalid values. */
  parse: (stored: string | null) => T;
  /** Serializes a value for storage, or returns null to remove the key. */
  format: (value: T) => string | null;
  /** When true, namespaces the storage key per account. */
  scoped?: true;
}

function oneOf<const T extends string>(values: readonly T[], fallback: T) {
  return {
    parse: (stored: string | null): T => values.find((value) => value === stored) ?? fallback,
    format: (value: T): string => value,
  };
}

/** Schema definitions for all device settings (storage keys, parsers, and formatters). */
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
    ...oneOf(["low", "high"], "low"),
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
  imageView: {
    key: "streamist:image-view",
    ...oneOf(["grid", "list"], "grid"),
  },
  albumOrder: {
    key: "streamist:album-order",
    ...oneOf(ALBUM_PAGE_ORDERS, "added"),
  },
  playlistOrder: {
    key: "streamist:playlist-order",
    ...oneOf(PLAYLIST_PAGE_ORDERS, "title"),
  },
  panelSizes: {
    key: panelSizesKey,
    parse: parsePanelSizes,
    format: (value) => JSON.stringify(value),
  },
  appLink: {
    key: "streamist:device:app-link",
    parse: (stored) => stored !== "off",
    format: (value) => (value ? "on" : "off"),
  },
  deviceName: {
    key: "streamist:playback-device-name",
    parse: (stored) => clipLine(stored ?? "", DEVICE_NAME_MAX_LENGTH) || null,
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

/** Reads all device settings from `storage`, using `keyOf` to namespace account-scoped keys. */
export function readDeviceSettings(
  storage: Pick<Storage, "getItem">,
  keyOf: (key: string) => string,
): DeviceSettings {
  return settingsFrom((name) => {
    const { key, scoped } = deviceSettings[name];
    return storage.getItem(scoped ? keyOf(key) : key);
  });
}

// The generic ties the format to the value of the same setting.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
function formatted<Name extends keyof DeviceSettings>(settings: DeviceSettings, name: Name) {
  return deviceSettings[name].format(settings[name]);
}

/** Serializes non-default settings to JSON for the SSR cookie. */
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

/** Parses the SSR settings cookie, tolerating malformed or truncated values. */
export function parseDeviceSettings(cookie: string | null | undefined): DeviceSettings {
  let stored: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(cookie ?? "{}");
    if (value && typeof value === "object") {
      stored = value as Record<string, unknown>;
    }
  } catch {
    // Fall back to defaults during SSR; the client will re-read localStorage on hydration.
  }
  return settingsFrom((name) => {
    const value = stored[name];
    return typeof value === "string" ? value : null;
  });
}

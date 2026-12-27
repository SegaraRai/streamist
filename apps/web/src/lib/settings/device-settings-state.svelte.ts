import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { defaultPlaybackDeviceName, playbackDeviceKind } from "#lib/playback/device.ts";
import { watchStorage } from "#lib/storage-sync.ts";
import { platform } from "#platform/client";

import {
  DEFAULT_DEVICE_SETTINGS,
  deviceSettings,
  formatDeviceSettings,
  readDeviceSettings,
  type DeviceSettings,
} from "./device-settings.ts";

/** Scope helpers required by `DeviceSettingsState` for storage keys and cookie paths. */
export interface DeviceSettingsScope {
  key(name: string): string;
  href(path: string): string;
}

/** Returns the default device name derived from platform and user agent. */
export function defaultDeviceName(userAgent: string): string {
  return defaultPlaybackDeviceName(playbackDeviceKind(platform, userAgent), userAgent);
}

/**
 * Reactive store for device-local preferences. Persists values in localStorage and mirrors
 * non-default settings to a cookie so SSR matches client rendering. Initial render uses SSR
 * values until `start()` loads from localStorage.
 */
export class DeviceSettingsState {
  values = $state.raw<DeviceSettings>(DEFAULT_DEVICE_SETTINGS);
  #defaultName = $state("");
  #started = false;
  readonly #scope: DeviceSettingsScope;
  readonly #listeners = new Set<(previous: DeviceSettings) => void>();

  constructor(scope: DeviceSettingsScope) {
    this.#scope = scope;
  }

  /** Effective device display name reported to other devices. */
  get deviceName(): string {
    return this.values.deviceName ?? this.#defaultName;
  }

  /** Seeds initial values from SSR cookies and the server-detected default device name. */
  seed(values: DeviceSettings, defaultName: string): void {
    if (defaultName) {
      this.#defaultName = defaultName;
    }
    if (!this.#started) {
      this.values = values;
    }
  }

  /** Loads settings from localStorage and subscribes to cross-tab storage changes. */
  start(): void {
    if (this.#started) {
      return;
    }
    this.#started = true;
    this.#defaultName ||= defaultDeviceName(navigator.userAgent);
    this.#read();
    const keys = Object.values(deviceSettings).map(({ key, scoped }) =>
      scoped ? this.#scope.key(key) : key,
    );
    // Listener lives for the lifetime of the page, matching AppState.
    watchStorage(keys, () => {
      const previous = this.values;
      this.#read();
      for (const listener of this.#listeners) {
        listener(previous);
      }
    });
  }

  set<Name extends keyof DeviceSettings>(name: Name, value: DeviceSettings[Name]): void {
    this.values = { ...this.values, [name]: value };
    const { key, scoped, format } = deviceSettings[name];
    const stored = format(value);
    const storageKey = scoped ? this.#scope.key(key) : key;
    if (stored === null) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, stored);
    }
    this.#tellServer();
  }

  /** Registers a listener invoked when another tab updates a setting; returns an unsubscribe function. */
  watch(changed: (previous: DeviceSettings) => void): () => void {
    this.#listeners.add(changed);
    return () => {
      this.#listeners.delete(changed);
    };
  }

  #read(): void {
    this.values = readDeviceSettings(localStorage, (key) => this.#scope.key(key));
    this.#tellServer();
  }

  #tellServer(): void {
    writePageCookie(pageCookies.settings, formatDeviceSettings(this.values), this.#scope.href("/"));
  }
}

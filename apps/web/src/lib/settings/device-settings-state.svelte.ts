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

/** What the settings need to know of the scope of their page. */
export interface DeviceSettingsScope {
  key(name: string): string;
  href(path: string): string;
}

/** The name a device has until it is given one, unless its system has one for it. */
export function defaultDeviceName(userAgent: string): string {
  return defaultPlaybackDeviceName(playbackDeviceKind(platform, userAgent), userAgent);
}

/**
 * The settings of this device, as every screen reads and changes them. localStorage holds them;
 * a cookie repeats them, so that the server renders a page with the same ones. The first render
 * takes the server's, and `start` then reads the device's own.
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

  /** This device's name, as other devices list it. */
  get deviceName(): string {
    return this.values.deviceName ?? this.#defaultName;
  }

  /** Takes what the server rendered with. Only the server learns what the system calls a device. */
  seed(values: DeviceSettings, defaultName: string): void {
    if (defaultName) {
      this.#defaultName = defaultName;
    }
    if (!this.#started) {
      this.values = values;
    }
  }

  /** Reads the settings stored here, and follows the other tabs of this browser from then on. */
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
    // Lives as long as the page, as the app state that holds it does.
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

  /** Calls `changed` when another tab changed a setting; returns the function that stops. */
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

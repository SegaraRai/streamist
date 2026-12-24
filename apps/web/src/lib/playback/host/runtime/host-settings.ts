import type { PlayerSettings } from "#lib/playback/player/environment.ts";
import { DEFAULT_DEVICE_SETTINGS, type DeviceSettings } from "#lib/settings/device-settings.ts";

import type { HostSettings } from "../protocol.ts";

/** The device's settings as the page last told them; the volume may change here too. */
export class HostSettingsState implements PlayerSettings {
  values: DeviceSettings;
  deviceName: string;

  readonly #onVolume: (volume: number) => void;
  /** The volume as the page has it. */
  #pageVolume: number | null;
  readonly #listeners = new Set<(previous: DeviceSettings) => void>();

  constructor(settings: HostSettings, onVolume: (volume: number) => void) {
    this.values = {
      ...DEFAULT_DEVICE_SETTINGS,
      ...settings,
    };
    this.deviceName = settings.deviceName;
    this.#pageVolume = settings.volume;
    this.#onVolume = onVolume;
  }

  set<Name extends keyof DeviceSettings>(name: Name, value: DeviceSettings[Name]): void {
    this.values = {
      ...this.values,
      [name]: value,
    };
    const { volume } = this.values;
    if (name === "volume" && volume !== null && volume !== this.#pageVolume) {
      this.#pageVolume = volume;
      this.#onVolume(volume);
    }
  }

  /** The page moved its slider there. */
  volumeChosen(volume: number): void {
    this.#pageVolume = volume;
  }

  watch(changed: (previous: DeviceSettings) => void): () => void {
    this.#listeners.add(changed);
    return () => {
      this.#listeners.delete(changed);
    };
  }

  /** Takes what the page says. The volume comes with every step of its slider instead. */
  update(settings: HostSettings): void {
    const previous = this.values;
    this.values = {
      ...previous,
      ...settings,
      volume: previous.volume,
    };
    this.deviceName = settings.deviceName;
    for (const listener of this.#listeners) {
      listener(previous);
    }
  }
}

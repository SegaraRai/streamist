import {
  DEFAULT_PLAYBACK_SETTINGS,
  type PlaybackSettings,
  type PlayerSettings,
} from "../settings.ts";
import type { HostSettings } from "./protocol.ts";

/** Host copy of device playback settings; volume can also be updated remotely by the host. */
export class HostSettingsState implements PlayerSettings {
  values: PlaybackSettings;
  deviceName: string;

  readonly #onVolume: (volume: number) => void;
  /** Last volume known to the open page. */
  #pageVolume: number | null;
  readonly #listeners = new Set<(previous: PlaybackSettings) => void>();

  constructor(settings: HostSettings, onVolume: (volume: number) => void) {
    this.values = {
      ...DEFAULT_PLAYBACK_SETTINGS,
      ...settings,
    };
    this.deviceName = settings.deviceName;
    this.#pageVolume = settings.volume;
    this.#onVolume = onVolume;
  }

  set<Name extends keyof PlaybackSettings>(name: Name, value: PlaybackSettings[Name]): void {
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

  /** Records a volume change initiated by the page's slider so it is not echoed back. */
  volumeChosen(volume: number): void {
    this.#pageVolume = volume;
  }

  watch(changed: (previous: PlaybackSettings) => void): () => void {
    this.#listeners.add(changed);
    return () => {
      this.#listeners.delete(changed);
    };
  }

  /** Returns the current settings snapshot for persistence or new pages. */
  get current(): HostSettings {
    const { playbackQuality, normalization, gapless, volume } = this.values;
    return {
      playbackQuality,
      normalization,
      gapless,
      volume,
      deviceName: this.deviceName,
    };
  }

  /** Applies settings from a newly opened page and pushes any host-side volume change back to it. */
  opened(settings: HostSettings): void {
    this.update(settings);
    this.#pageVolume = settings.volume;
    const { volume } = this.values;
    if (volume !== null) {
      this.set("volume", volume);
    }
  }

  /** Applies non-volume settings from the page; volume is updated via `volume` messages instead. */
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

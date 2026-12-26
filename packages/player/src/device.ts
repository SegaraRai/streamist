import { DEFAULT_VOLUME } from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";
import { DEVICE_NAME_MAX_LENGTH, clipLine } from "@streamist/core/text";

import type { Cell, NewCell } from "./cell.ts";
import type { Normalization, PlaybackQuality, PlayerSettings } from "./settings.ts";

/**
 * This device's own playback settings: its name, audio quality, selected variant, and volume
 * (including rate-limiting when steering another device's volume slider).
 */
export class PlayerDevice {
  readonly #selectedVariantId: Cell<string | null>;
  readonly #volume: Cell<number>;
  #localVolume = DEFAULT_VOLUME;
  /** The volume unmuting returns to. */
  #audibleVolume = DEFAULT_VOLUME;
  #volumeReportTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #remoteVolumes = new Map<DeviceId, { volume: number }>();
  /**
   * Until when this page's slider leads the playing device's reported volume, so trailing reports
   * from the other device do not pull the slider backward while it moves.
   */
  #remoteVolumeLeadsUntil = 0;

  readonly #settings: () => PlayerSettings;

  constructor(settings: () => PlayerSettings, cell: NewCell) {
    this.#settings = settings;
    this.#selectedVariantId = cell<string | null>(null);
    this.#volume = cell<number>(DEFAULT_VOLUME);
  }

  get selectedVariantId(): string | null {
    return this.#selectedVariantId.value;
  }

  set selectedVariantId(value: string | null) {
    this.#selectedVariantId.value = value;
  }

  /** The volume shown on the slider: this device's, or the playing device's while mirroring. */
  get volume(): number {
    return this.#volume.value;
  }

  set volume(value: number) {
    this.#volume.value = value;
  }

  get quality(): PlaybackQuality {
    return this.#settings().values.playbackQuality;
  }

  get normalization(): Normalization {
    return this.#settings().values.normalization;
  }

  get gapless(): boolean {
    return this.#settings().values.gapless;
  }

  get deviceName(): string {
    return this.#settings().deviceName;
  }

  get localVolume(): number {
    return this.#localVolume;
  }

  /** Takes the volume the device last played at, and shows it unless another device's shows. */
  useStoredVolume(show: boolean) {
    this.#localVolume = this.#settings().values.volume ?? this.#localVolume;
    if (show) {
      this.volume = this.#localVolume;
    }
  }

  /** Calls `changed` when another tab of this browser, which is the same device, chose a quality. */
  watchQuality(changed: () => void): () => void {
    return this.#settings().watch((previous) => {
      if (previous.playbackQuality !== this.quality) {
        changed();
      }
    });
  }

  /** Takes a volume kept with the saved queue, from before the device settings had it. */
  adoptSavedVolume(volume: number, show: boolean) {
    if (this.#settings().values.volume === null) {
      this.#settings().set("volume", volume);
      this.useStoredVolume(show);
    }
  }

  activateLocal() {
    this.volume = this.#localVolume;
  }

  /** Adopts the playing device's volume unless the user just dragged the slider here. */
  syncRemoteVolume(remoteVolume: number | null | undefined, fallbackToLocal = false) {
    if (Date.now() < this.#remoteVolumeLeadsUntil) {
      return;
    }
    if (remoteVolume != null) {
      this.volume = remoteVolume;
    } else if (fallbackToLocal) {
      this.volume = this.#localVolume;
    }
  }

  rename(name: string): string | null {
    const tidied = clipLine(name, DEVICE_NAME_MAX_LENGTH);
    if (!tidied) {
      return null;
    }
    this.#settings().set("deviceName", tidied);
    return tidied;
  }

  setQuality(value: string): boolean {
    if (value !== "low" && value !== "high") {
      return false;
    }
    this.#settings().set("playbackQuality", value);
    return true;
  }

  /** Updates this device's own volume and debounces reporting the final value to the hub. */
  setLocalVolume(
    value: number,
    options: {
      isLocalTarget: boolean;
      onReport: (volume: number) => void;
    },
  ) {
    this.#localVolume = value;
    if (options.isLocalTarget) {
      this.volume = value;
    }
    if (this.#volumeReportTimer) {
      clearTimeout(this.#volumeReportTimer);
    }
    // A slider sends many values; other devices only need the last one.
    this.#volumeReportTimer = setTimeout(() => {
      this.#volumeReportTimer = null;
      this.#settings().set("volume", this.#localVolume);
      options.onReport(this.#localVolume);
    }, 300);
  }

  /**
   * Moves the slider for either a remote device or this one. Returns the new volume when it
   * applies locally, or null when it was forwarded to another device.
   */
  setSliderVolume(
    value: number,
    remoteDeviceId: DeviceId | null,
    sendRemote: (deviceId: DeviceId, volume: number) => void,
  ): number | null {
    if (this.volume > 0) {
      this.#audibleVolume = this.volume;
    }
    if (remoteDeviceId) {
      this.volume = value;
      this.#remoteVolumeLeadsUntil = Date.now() + 1_000;
      this.sendRemoteVolume(remoteDeviceId, value, sendRemote);
      return null;
    }
    return value;
  }

  nextMuteVolume(): number {
    return this.volume > 0 ? 0 : this.#audibleVolume;
  }

  /**
   * Sends a slider's values to another device at most ten times a second, ending with the last:
   * the hub closes a connection that floods it.
   */
  sendRemoteVolume(
    deviceId: DeviceId,
    volume: number,
    send: (deviceId: DeviceId, volume: number) => void,
  ) {
    const pending = this.#remoteVolumes.get(deviceId);
    if (pending) {
      pending.volume = volume;
      return;
    }
    send(deviceId, volume);
    const next = { volume };
    this.#remoteVolumes.set(deviceId, next);
    setTimeout(() => {
      this.#remoteVolumes.delete(deviceId);
      if (next.volume !== volume) {
        this.sendRemoteVolume(deviceId, next.volume, send);
      }
    }, 100);
  }
}

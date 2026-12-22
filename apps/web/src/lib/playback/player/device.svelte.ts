import { DEFAULT_VOLUME, type DeviceId } from "@streamist/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { defaultPlaybackDeviceName, playbackDeviceKind } from "#lib/playback/device.ts";
import {
  playbackQualityKey,
  storePlaybackQuality,
  storedPlaybackQuality,
  type PlaybackQuality,
} from "#lib/settings/device-settings.ts";
import { watchStorage } from "#lib/storage-sync.ts";
import { platform } from "#platform/client";

const DEVICE_NAME_KEY = "streamist:playback-device-name";

/**
 * This device's own playback settings: its name, audio quality, selected variant, and volume
 * (including rate-limiting when steering another device's volume slider).
 */
export class PlayerDevice {
  quality = $state<PlaybackQuality>("auto");
  selectedVariantId = $state<string | null>(null);
  deviceName = $state("");
  /** The volume shown on the slider: this device's, or the playing device's while mirroring. */
  volume = $state(DEFAULT_VOLUME);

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

  get localVolume(): number {
    return this.#localVolume;
  }

  init(client: ClientContext) {
    this.quality = storedPlaybackQuality();
    this.deviceName = this.#storedName(client);
  }

  /**
   * Follows the quality and name that another tab of this browser chooses: the tabs are one
   * device. Calls `qualityChanged` when the quality does change.
   */
  watch(client: ClientContext, qualityChanged: () => void): () => void {
    return watchStorage([playbackQualityKey, client.key(DEVICE_NAME_KEY)], () => {
      this.deviceName = this.#storedName(client);
      const quality = storedPlaybackQuality();
      if (quality !== this.quality) {
        this.quality = quality;
        qualityChanged();
      }
    });
  }

  #storedName(client: ClientContext): string {
    return (
      localStorage.getItem(client.key(DEVICE_NAME_KEY)) ??
      defaultPlaybackDeviceName(
        playbackDeviceKind(platform, navigator.userAgent),
        navigator.userAgent,
      )
    );
  }

  /** Takes the volume this device had last, and shows it unless another device's shows. */
  applyRestoredVolume(volume: number, show: boolean) {
    this.#localVolume = volume;
    if (show) {
      this.volume = volume;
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

  rename(client: ClientContext, name: string): string | null {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) {
      return null;
    }
    this.deviceName = trimmed;
    localStorage.setItem(client.key(DEVICE_NAME_KEY), trimmed);
    return trimmed;
  }

  setQuality(value: string): boolean {
    if (value !== "auto" && value !== "low" && value !== "high") {
      return false;
    }
    this.quality = value;
    storePlaybackQuality(value);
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

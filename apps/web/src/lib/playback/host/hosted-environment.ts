import { prefetchCount, type PlayerEnvironment } from "@streamist/player";
import {
  HostLink,
  hostedBackend,
  type HostSettings,
  type PlaybackHostBridge,
} from "@streamist/player/host-link";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { pageWakeups } from "#lib/playback/page-wakeups.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";

/** Page dependencies passed to `HostedPlayer` when playback runs in the native host. */
export interface HostedPage {
  readonly client: ClientContext;
  readonly user: {
    readonly id: string;
    readonly locale?: string | undefined;
  } | null;
  readonly device: DeviceSettingsState;
}

/**
 * Adapts `PlayerEnvironment` for pages whose audio engine runs in the native app host.
 * The page never plays audio directly; it mirrors host playback state and forwards user commands.
 */
export class HostedPlayer {
  /** Called when another device updates this device's volume. */
  onVolume: () => void = () => {};

  readonly #bridge: PlaybackHostBridge;
  readonly #page: HostedPage;
  #link: HostLink | null = null;

  constructor(bridge: PlaybackHostBridge, page: HostedPage) {
    this.#bridge = bridge;
    this.#page = page;
  }

  environment(page: PlayerEnvironment): PlayerEnvironment {
    return {
      ...page,
      // Defer reading `deviceKind` until needed, since SSR has no user agent.
      get deviceKind() {
        return page.deviceKind;
      },
      // Always forward commands to the native host, which handles offline playback itself.
      isOnline: () => true,
      openBackend: () => Promise.resolve(hostedBackend((volume) => this.#link?.setVolume(volume))),
      offlineUrl: () => undefined,
      openLink: (userId, handlers) => {
        const { client } = this.#page;
        this.#link = new HostLink(
          this.#bridge,
          {
            handlers,
            opening: () => ({
              type: "open",
              account: client.scope.account ?? "",
              profile: client.scope.profile ?? "owner",
              user: {
                id: userId,
                locale: this.#page.user?.locale,
              },
              deviceId: page.deviceId(userId),
              deviceKind: page.deviceKind,
              settings: this.#settings,
              network: {
                online: navigator.onLine,
                prefetch: prefetchCount(navigator),
              },
            }),
            onVolume: (volume) => {
              this.#page.device.set("volume", volume);
              this.onVolume();
            },
            onFailure: (failure) => {
              page.failed(failure);
            },
          },
          pageWakeups,
        );
        return this.#link;
      },
      // Queue persistence and play tracking are managed by the native host.
      loadPlayer: () => Promise.resolve(null),
      savePlayer: () => Promise.resolve(),
      holdPlay: () => () => {},
      savePlay: () => Promise.resolve(),
      finishPlay: () => this.#link?.sendHistory(true) ?? Promise.resolve(),
      sendPlays: async (userId) => {
        // Also flush any legacy play records still stored in the page's IndexedDB.
        await Promise.all([page.sendPlays(userId), this.#link?.sendHistory(false)]);
      },
    };
  }

  /** Notifies the native host that playback settings changed. */
  settingsChanged(): void {
    this.#link?.settingsChanged();
  }

  artworkReady(id: string, url: string): void {
    this.#link?.artworkReady(id, url);
  }

  get #settings(): HostSettings {
    const { values, deviceName } = this.#page.device;
    const { playbackQuality, normalization, gapless, volume } = values;
    return {
      playbackQuality,
      normalization,
      gapless,
      volume,
      deviceName,
    };
  }

  /** Serializes host-relevant settings (excluding volume) for change detection. */
  settingsKey(): string {
    return JSON.stringify({ ...this.#settings, volume: null });
  }
}

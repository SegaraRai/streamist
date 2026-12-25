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

/** What a page with its player in the app's host has to give it, and to take over from it. */
export interface HostedPage {
  readonly client: ClientContext;
  readonly user: {
    readonly id: string;
    readonly locale?: string | undefined;
  } | null;
  readonly device: DeviceSettingsState;
}

/**
 * The environment of a page whose player runs in the app's host. The page's own player never
 * plays: it mirrors the host's, as it would another device's, and sends it what the user does.
 */
export class HostedPlayer {
  /** Called when another device set the volume of this one. */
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
      // `deviceKind` is read when it is needed: the server has no user agent.
      get deviceKind() {
        return page.deviceKind;
      },
      // The host knows what to do without a connection, so everything goes there.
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
      // The host keeps the queue, and what it played.
      loadPlayer: () => Promise.resolve(null),
      savePlayer: () => Promise.resolve(),
      holdPlay: () => () => {},
      savePlay: () => Promise.resolve(),
      finishPlay: () => this.#link?.sendHistory(true) ?? Promise.resolve(),
      sendPlays: async (userId) => {
        // Earlier versions kept the history in the page: what is left of it goes from there.
        await Promise.all([page.sendPlays(userId), this.#link?.sendHistory(false)]);
      },
    };
  }

  /** Tells the host the settings it goes by. To be called when one of them changed. */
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

  /** The settings that the host goes by, to compare. */
  settingsKey(): string {
    return JSON.stringify({ ...this.#settings, volume: null });
  }
}

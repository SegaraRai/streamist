import type { Track } from "@streamist/client";
import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import type { PlayerView, User } from "@streamist/core";
import { untrack } from "svelte";

import type { TrackText } from "#lib/api.ts";
import { viewLibrary } from "#lib/library/library-view.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { HostedPlayer } from "#lib/playback/host/hosted-environment.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import { playbackHost } from "#platform/playback-host";

import type { PlayerCoreHost } from "./environment.ts";
import { PlayerMetadata } from "./metadata.svelte.ts";
import { pageEnvironment, type PageEnvironmentHost } from "./page-environment.ts";
import { PlayerCore } from "./player-core.svelte.ts";
import { PlayerPresentation } from "./presentation.svelte.ts";
import { QueueList } from "./queue-list.svelte.ts";

/** What the player needs from the app it belongs to. */
export interface PlayerHost extends PlayerCoreHost, PageEnvironmentHost {
  readonly user: User | null;
  readonly library: PageEnvironmentHost["library"];
  readonly offline: OfflineState;
  readonly device: DeviceSettingsState;
}

/**
 * The account's playback as this page plays, shows and controls it. In the native apps the app's
 * host plays, and this page is what shows and controls it.
 */
export class PlayerState extends PlayerCore {
  /** Whether the page came with the news that nothing plays. */
  #seededIdle = $state(false);

  readonly ui: PlayerPresentation;

  readonly #list: QueueList;
  readonly #metadata: PlayerMetadata;
  /** The player of the app's host, if this page does not play by itself. */
  readonly #hosted: HostedPlayer | null;
  #stopFollowing: (() => void) | null = null;

  constructor(host: PlayerHost) {
    const metadata = new PlayerMetadata(host);
    const bridge = playbackHost(host.client);
    const hosted = bridge && new HostedPlayer(bridge, host);
    const environment = pageEnvironment(host, metadata);

    super(host, hosted?.environment(environment) ?? environment);

    this.#list = new QueueList(this.parts.queue);
    this.#metadata = metadata;
    this.#hosted = hosted;
    if (hosted) {
      metadata.onArtworkReady = (id, url) => hosted.artworkReady(id, url);
      hosted.onVolume = () => this.parts.device.useStoredVolume(this.hub.target === "local");
    }

    this.ui = new PlayerPresentation(
      () => {
        const current = this.current;
        return {
          current,
          queue: this.queue,
          currentIndex: this.currentIndex,
          artwork: current?.artwork ?? null,
          positionSeconds: this.position,
          durationSeconds: current?.duration ?? 0,
          playing: this.playing,
          volume: this.volume,
          lyrics: this.#metadata.lyricsFor(current),
          credits: current?.credits ?? [],
          offline: Boolean(current && this.#metadata.offlineUrl(current.id)),
          outputDevice: {
            id: "default",
            label: "This device",
            kind: this.parts.audio.outputKind,
          },
          shuffle: this.shuffle,
          repeat: this.repeat,
        };
      },
      {
        play: (track, context) => this.play(track, context),
        toggle: () => this.toggle(),
        playNext: () => this.playNext(),
        playPrevious: () => this.playPrevious(),
        seek: (positionSeconds) => this.seek(positionSeconds),
        setVolume: (volume) => this.setVolume(volume),
        toggleShuffle: () => this.toggleShuffle(),
        cycleRepeat: () => this.cycleRepeat(),
        moveInQueue: (entryId, to) => this.moveInQueue(entryId, to),
        removeFromQueue: (entryId) => this.removeFromQueue(entryId),
        playNextAfterCurrent: (track) => this.playNextAfterCurrent(track),
      },
    );
  }

  /**
   * Shows what the page came with, on the server and in the browser alike, until this page has
   * joined the hub or, without one, restored its own queue. `undefined` is not known.
   */
  seed(player: PlayerView | null | undefined, ownDeviceId: string | null): void {
    if (this.restoreStatus !== "idle") {
      return;
    }
    this.parts.device.useStoredVolume(true);
    if (player === undefined) {
      return;
    }
    this.#seededIdle = player === null;
    this.hub.seed(player?.device ?? null, ownDeviceId);
    if (!player) {
      return;
    }
    this.parts.queue.seed(player, player.entities ? viewLibrary(player.entities).tracks : []);
    this.parts.audio.playing = player.playing;
    this.parts.audio.position = Math.min(
      player.positionMs / 1000,
      this.current?.duration ?? Infinity,
    );
    this.parts.device.syncRemoteVolume(player.device?.volume);
    if (player.text) {
      this.#metadata.seedText(player.current.trackId, player.text);
    }
  }

  /** The entries of the queue that the page can show, those that played included. */
  get queue(): readonly PlaybackQueueItem<Track>[] {
    return this.#list.items;
  }

  /** The index of the current entry in `queue`, or -1. */
  get currentIndex(): number {
    return this.#list.currentIndex;
  }

  /** The entries that follow the current one, including the next pass while repeating. */
  get upcoming(): readonly PlaybackQueueItem<Track>[] {
    return this.#list.upcoming;
  }

  get upcomingCount(): number {
    return this.#list.upcomingCount;
  }

  /** Whether nothing plays, as opposed to that not being known yet. */
  get idle(): boolean {
    return !this.current && (this.#seededIdle || this.restoreStatus === "ready");
  }

  get presentation() {
    return this.ui.model;
  }

  /** Sets up this page's audio backend. Playback starts paused, with nothing loaded. */
  override async start(): Promise<void> {
    await super.start();
    this.#metadata.watch({
      current: () => this.current,
      queue: () => this.queue,
      currentIndex: () => this.currentIndex,
      upcoming: () => this.upcoming,
      audio: () => this.parts.audio,
      ownsAudio: () => this.parts.session.ownsAudio,
      media: (track) => this.media(track),
      syncMediaSession: () => this.updateSystemControls(),
    });
    this.#stopFollowing?.();
    this.#stopFollowing = $effect.root(() => {
      for (const follower of this.followers) {
        $effect(() => {
          follower.read();
          untrack(() => follower.tell());
        });
      }
      $effect(() => {
        this.#hosted?.settingsKey();
        untrack(() => this.#hosted?.settingsChanged());
      });
    });
  }

  /** Stops playing and forgets the queue when the user signs out. */
  override clear(): void {
    this.#metadata.stop();
    this.#stopFollowing?.();
    this.#stopFollowing = null;
    super.clear();
  }

  /** Reads a track's comment and lyrics, cached per track version. */
  trackText(track: Track): Promise<TrackText> {
    return this.#metadata.trackText(track);
  }

  protected override trackChanged(): void {
    this.#metadata.loadCurrentText(this.current, (trackId) => this.current?.id === trackId);
  }
}

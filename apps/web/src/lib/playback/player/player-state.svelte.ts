import { msg } from "@lingui/core/macro";
import type { Track } from "@streamist/client";
import { viewLibrary } from "@streamist/client/library-view";
import type { User } from "@streamist/core/library";
import type { PlaybackContext, PlayerView } from "@streamist/core/playback";
import { PlayerCore, type ListedTrack, type PlayerCoreHost } from "@streamist/player";
import { untrack } from "svelte";

import type { TrackText } from "#lib/api.ts";
import { errorMessage } from "#lib/i18n.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { HostedPlayer } from "#lib/playback/host/hosted-environment.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import { playbackHost } from "#platform/playback-host";

import { PlayerMetadata } from "./metadata.svelte.ts";
import { pageEnvironment, type PageEnvironmentHost } from "./page-environment.ts";
import { PlayerPresentation } from "./presentation.svelte.ts";
import { QueueList, type QueueListItem } from "./queue-list.svelte.ts";

/** Host interface required by `PlayerState` from `AppState`. */
export interface PlayerHost extends PlayerCoreHost, PageEnvironmentHost {
  readonly user: User | null;
  readonly library: PageEnvironmentHost["library"];
  readonly offline: OfflineState;
  readonly device: DeviceSettingsState;
}

/**
 * Reactive playback controller for the active account/profile. On web it runs audio locally; in
 * native apps it mirrors and controls playback hosted in the native backend.
 */
export class PlayerState extends PlayerCore {
  /** True when SSR explicitly reported an idle playback state (nothing playing). */
  #seededIdle = $state(false);

  readonly ui: PlayerPresentation;

  readonly #host: PlayerHost;
  readonly #list: QueueList;
  readonly #metadata: PlayerMetadata;
  /** Bridge to the native host player when audio runs outside the webview. */
  readonly #hosted: HostedPlayer | null;
  #stopFollowing: (() => void) | null = null;
  /** Counts what was chosen to play, so that a list that arrives late does not replace it. */
  #choices = 0;

  constructor(host: PlayerHost) {
    const metadata = new PlayerMetadata(host);
    const bridge = playbackHost(host.client);
    const hosted = bridge && new HostedPlayer(bridge, host);
    const environment = pageEnvironment(host, metadata);

    super(host, hosted?.environment(environment) ?? environment);

    this.#host = host;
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
   * Seeds initial player state from SSR route data so server and client match until the client
   * connects to the playback hub or restores its local queue. `undefined` means unknown.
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

  /** Resolved queue items available to the UI, including already-played entries. */
  get queue(): readonly QueueListItem[] {
    return this.#list.items;
  }

  /** The index of the current entry in `queue`, or -1. */
  get currentIndex(): number {
    return this.#list.currentIndex;
  }

  /** Upcoming queue entries after the current track, including the wrapped pass when repeating. */
  get upcoming(): readonly QueueListItem[] {
    return this.#list.upcoming;
  }

  get upcomingCount(): number {
    return this.#list.upcomingCount;
  }

  /** True when playback is confirmed idle (no current track), as opposed to still loading. */
  get idle(): boolean {
    return !this.current && (this.#seededIdle || this.restoreStatus === "ready");
  }

  get presentation() {
    return this.ui.model;
  }

  /** Initializes the audio backend and reactive effects. Playback starts paused with an empty queue. */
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
        // While the library is on the server, what plays next has to be fetched ahead.
        void this.parts.queue.prepareCurrent();
      });
      $effect(() => {
        this.#hosted?.settingsKey();
        untrack(() => this.#hosted?.settingsChanged());
      });
    });
  }

  override play(...[track, context, options]: Parameters<PlayerCore["play"]>): Promise<void> {
    this.#choices += 1;
    this.#remember([track, ...(context ?? [])]);
    return super.play(track, context, options);
  }

  override enqueue(tracks: readonly ListedTrack[], next: boolean): void {
    this.#remember(tracks);
    super.enqueue(tracks, next);
  }

  /**
   * Plays what a list names, whose tracks may have to be asked for: from its start, or from the
   * track `from`.
   */
  async playListed(
    list: Promise<readonly ListedTrack[]>,
    source: PlaybackContext | null,
    { shuffled = false, from }: { shuffled?: boolean; from?: ListedTrack } = {},
  ): Promise<void> {
    this.#choices += 1;
    const choice = this.#choices;
    let tracks: readonly ListedTrack[];
    try {
      tracks = await list;
    } catch (error) {
      if (choice === this.#choices) {
        this.#host.error = errorMessage(error, msg`Could not start playing`);
      }
      return;
    }
    if (choice !== this.#choices) {
      return;
    }
    const first = from ?? tracks[0];
    if (shuffled) {
      await this.playShuffled(tracks, source);
    } else if (first) {
      await this.play(first, tracks, {
        source,
      });
    }
  }

  #remember(tracks: readonly ListedTrack[]): void {
    this.#host.library.fetcher?.remember(tracks);
  }

  /** Stops playback and resets queue state on sign-out. */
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

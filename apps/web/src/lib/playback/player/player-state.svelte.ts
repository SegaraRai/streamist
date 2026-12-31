import { msg } from "@lingui/core/macro";
import type { Track } from "@streamist/client";
import { viewLibrary } from "@streamist/client/library-view";
import type { User } from "@streamist/core/library";
import type { PlaybackContext, PlayerView } from "@streamist/core/playback";
import { PlayerCore, type ListedTrack, type PlayerCoreHost } from "@streamist/player";
import { untrack } from "svelte";

import type { TrackText } from "#lib/api.ts";
import { errorMessage } from "#lib/i18n.ts";
import { Turns } from "#lib/loading/turns.svelte.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { HostedPlayer } from "#lib/playback/host/hosted-environment.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import { playbackHost } from "#platform/playback-host";

import { PlayerMetadata } from "./metadata.svelte.ts";
import { pageEnvironment, type PageEnvironmentHost } from "./page-environment.ts";
import { PlayerPresentation } from "./presentation.svelte.ts";
import { QueueList, type QueueListItem, type QueueNeighbors } from "./queue-list.svelte.ts";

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
  /** Tracks the active playback selection so late-arriving track lists do not override newer selections. */
  readonly #choices = new Turns((error) => {
    this.#host.error = errorMessage(error, msg`Could not start playing`);
  });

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
        playInAlbum: (track) => this.playInAlbum(track),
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

  /** The entries that Previous and Next would play. */
  get neighbors(): QueueNeighbors {
    return this.#list.neighbors;
  }

  get upcomingCount(): number {
    return this.#list.upcomingCount;
  }

  /** True when playback is confirmed idle (no current track), as opposed to still loading. */
  get idle(): boolean {
    return !this.current && (this.#seededIdle || this.restoreStatus === "ready");
  }

  /** Whether the sound comes from this page, and would stop if the page closed. */
  get playsHere(): boolean {
    return this.playing && this.parts.session.ownsAudio;
  }

  get presentation() {
    return this.ui.model;
  }

  /** Initializes the audio backend and reactive effects. Playback starts paused with an empty queue. */
  override async start(): Promise<void> {
    await super.start();
    this.#metadata.watch({
      current: () => this.current,
      neighbors: () => this.neighbors,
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
        // When the library is server-backed, prefetch upcoming tracks.
        void this.parts.queue.prepareCurrent();
      });
      $effect(() => {
        this.#hosted?.settingsKey();
        untrack(() => this.#hosted?.settingsChanged());
      });
    });
  }

  override play(...[track, context, options]: Parameters<PlayerCore["play"]>): Promise<void> {
    this.#choices.start();
    this.#remember([track, ...(context ?? [])]);
    return super.play(track, context, options);
  }

  override enqueue(tracks: readonly ListedTrack[], next: boolean): void {
    this.#remember(tracks);
    super.enqueue(tracks, next);
  }

  /**
   * Plays a track list (fetching track IDs if needed), starting from the beginning or from `from`.
   */
  async playListed(
    list: Promise<readonly ListedTrack[]>,
    source: PlaybackContext | null,
    { shuffled = false, from }: { shuffled?: boolean; from?: ListedTrack } = {},
  ): Promise<void> {
    this.#choices.start();
    let playing: Promise<void> | undefined;
    await this.#choices.ask(
      () => list,
      (tracks) => {
        const first = from ?? tracks[0];
        playing = shuffled
          ? this.playShuffled(tracks, source)
          : first &&
            this.play(first, tracks, {
              source,
            });
      },
    );
    await playing;
  }

  /**
   * Plays a list from its beginning, or pauses or resumes it if the queue was started from it.
   * `list` is called when the tracks are not loaded yet.
   */
  toggleListed(
    source: PlaybackContext,
    list: readonly ListedTrack[] | (() => Promise<readonly ListedTrack[]>),
  ): Promise<void> {
    return this.toggleSource(source, async () => {
      if (typeof list === "function") {
        await this.playListed(list(), source);
      } else if (list[0]) {
        await this.play(list[0], list, {
          source,
        });
      }
    });
  }

  /**
   * Plays a track within its album. For lists that only gather tracks, such as search results and
   * recently played tracks, whose other tracks are no reason to play them next.
   */
  playInAlbum(track: Track): Promise<void> {
    const { albumId: id } = track;
    if (!id) {
      return this.play(track, [track], {
        source: {
          kind: "tracks",
          id: null,
        },
      });
    }
    return this.playListed(
      this.#host.library.trackIds({
        of: "album",
        id,
      }),
      {
        kind: "album",
        id,
      },
      {
        from: track,
      },
    );
  }

  /** Plays a track within its album, or toggles playback if it is the current track. */
  toggleInAlbum(track: Track): Promise<void> {
    return this.current?.id === track.id ? this.toggle() : this.playInAlbum(track);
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

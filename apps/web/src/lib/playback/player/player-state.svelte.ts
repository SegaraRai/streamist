import { msg } from "@lingui/core/macro";
import type { Track } from "@streamist/client";
import type { PlaybackMedia } from "@streamist/client/playback-backend";
import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import {
  currentEntry,
  type AlbumId,
  type DeviceId,
  type PlayQueue,
  type PlaybackCommand,
  type PlaybackContext,
  type PlayerView,
  type QueueEntry,
  type TrackId,
  type User,
} from "@streamist/core";
import { untrack } from "svelte";

import { deviceId as storedDeviceId, type TrackText } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import { viewLibrary } from "#lib/library/library-view.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { playbackDeviceKind } from "#lib/playback/device.ts";
import { playbackGain, playsInAlbumOrder } from "#lib/playback/loudness.ts";
import type { PlaybackHub } from "#lib/playback/playback-hub.svelte.ts";
import { holdPlay, savePlay, sendPlays } from "#lib/playback/plays-outbox.ts";
import { prefetchCount } from "#lib/playback/prefetch.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import type { PlaybackQuality } from "#lib/settings/device-settings.ts";
import { platform } from "#platform/client";

import { PlayerAudio, type AudioCallbacks } from "./audio.svelte.ts";
import {
  COMMAND_TRACKS,
  buildPlayCommand,
  executePlaybackCommand,
  onTrackEnded,
  playNextLocal,
  type CommandContext,
} from "./commands.ts";
import { PlayerDevice } from "./device.svelte.ts";
import { PlayerMetadata } from "./metadata.svelte.ts";
import { loadSavedPlayer, savePlayerState } from "./persistence.ts";
import { PlayerPresentation } from "./presentation.svelte.ts";
import { PlayerQueue, type RepeatMode } from "./queue.svelte.ts";
import { PlayRecorder, type PlaySubject } from "./recorder.ts";
import { PlayerSession } from "./session.svelte.ts";

/** What the player needs from the app it belongs to. */
export interface PlayerHost {
  readonly client: ClientContext;
  readonly user: User | null;
  readonly library: LibraryState;
  readonly offline: OfflineState;
  readonly device: DeviceSettingsState;
  error: UiMessage | null;
  /** Another device or page changed the library; see `PlaybackConnectHandlers.onLibrary`. */
  libraryChanged(revision: number | null): void;
  /** The account's imports moved on; see `PlaybackConnectHandlers.onJobs`. */
  jobsChanged(): void;
}

/**
 * The account's playback as this page shows and controls it. This page either plays audio itself
 * or mirrors and steers whichever device is playing.
 */
export class PlayerState {
  restoreStatus = $state<"idle" | "restoring" | "ready" | "error">("idle");
  /** Whether the page came with the news that nothing plays. */
  #seededIdle = $state(false);

  readonly ui: PlayerPresentation;

  readonly #host: PlayerHost;
  readonly #queue: PlayerQueue;
  readonly #device = new PlayerDevice(() => this.#host.device);
  readonly #metadata: PlayerMetadata;
  readonly #recorder: PlayRecorder;
  readonly #audio: PlayerAudio;
  readonly #session: PlayerSession;
  readonly #commandContext: CommandContext;
  #unwatchDevice: (() => void) | null = null;
  #stopReserving: (() => void) | null = null;

  constructor(host: PlayerHost) {
    this.#host = host;
    this.#queue = new PlayerQueue(() => this.#host.library);
    this.#metadata = new PlayerMetadata(host);
    this.#recorder = new PlayRecorder({
      subject: () => this.#playSubject(),
      latest: () => this.hub.session?.history[0] ?? null,
      hold: holdPlay,
      save: async (play, open) => {
        const user = this.#host.user;
        if (user) {
          await savePlay(this.#host.client, user.id, play, open);
        }
      },
      onSaved: () => void this.sendHistory(),
    });
    const audio: AudioCallbacks = {
      current: () => this.current,
      playQueue: () => this.playQueue,
      media: (track) => this.#media(track),
      next: () => this.#nextMedia(),
      ownsAudio: () => this.#session.ownsAudio,
      lastPositionReport: () => this.#session.lastPositionReport,
      broadcast: (started) => this.#session.broadcast(started),
      persist: () => this.#persist(),
      syncMediaSession: () => this.#updateMediaSession(),
      onEnded: () => void this.#session.schedule(() => onTrackEnded(this.#commandContext)),
      onAdvanced: (change, holds) =>
        void this.#session.schedule(async () => {
          if (!holds()) {
            return;
          }
          if (change === "ended") {
            await onTrackEnded(this.#commandContext, true);
          } else {
            this.#queue.leaveRepeatOne();
            await playNextLocal(this.#commandContext, change, true);
          }
        }),
      onNextTrack: () => void this.playNext(),
      onPreviousTrack: () => void this.playPrevious(),
      onPlayRequested: () => {
        // The system knows only this device's player, which stands still, so it always offers to
        // play: the one button both starts and stops the device that plays.
        if (!this.#session.ownsAudio || !this.playing) {
          void this.toggle();
        }
      },
      onPauseRequested: () => {
        if (this.playing) {
          void this.toggle();
        }
      },
      onSkipFailed: () => playNextLocal(this.#commandContext, "failed"),
      onGiveUp: async () => {
        await this.#audio.stopAtCurrent("failed");
        this.#host.error = msg`This track could not be played.`;
      },
    };
    this.#audio = new PlayerAudio(audio, this.#recorder);
    this.#commandContext = {
      queue: this.#queue,
      audio: this.#audio,
      libraryTracks: () => this.#host.library.tracks,
      markReady: () => {
        this.restoreStatus = "ready";
      },
      onTrackChanged: () => this.#showCurrentText(),
      persist: () => this.#persist(),
      broadcast: () => this.#session.broadcast(),
      setLocalVolume: (volume) => this.#setLocalVolume(volume),
    };
    this.#session = new PlayerSession(this.#queue, this.#device, this.#audio, {
      client: () => this.#host.client,
      userId: () => this.#host.user?.id ?? null,
      library: () => this.#host.library,
      setError: (error) => {
        this.#host.error = error;
      },
      onLibraryChanged: (revision) => this.#host.libraryChanged(revision),
      onJobsChanged: () => this.#host.jobsChanged(),
      onTrackChanged: () => this.#showCurrentText(),
      execute: (command) => executePlaybackCommand(this.#commandContext, command),
      restore: () => this.#restore(),
    });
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
          offline: Boolean(current && this.#metadata.offlineUrl(current)),
          outputDevice: {
            id: "default",
            label: "This device",
            kind: this.#audio.outputKind,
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
    this.#device.useStoredVolume(true);
    if (player === undefined) {
      return;
    }
    this.#seededIdle = player === null;
    this.hub.seed(player?.device ?? null, ownDeviceId);
    if (!player) {
      return;
    }
    this.#queue.seed(player, player.entities ? viewLibrary(player.entities).tracks : []);
    this.#audio.playing = player.playing;
    this.#audio.position = Math.min(player.positionMs / 1000, this.current?.duration ?? Infinity);
    this.#device.syncRemoteVolume(player.device?.volume);
    if (player.text) {
      this.#metadata.seedText(player.current.trackId, player.text);
    }
  }

  /** Whether nothing plays, as opposed to that not being known yet. */
  get idle(): boolean {
    return !this.current && (this.#seededIdle || this.restoreStatus === "ready");
  }

  get presentation() {
    return this.ui.model;
  }

  get hub(): PlaybackHub {
    return this.#session.hub;
  }

  get playing(): boolean {
    return this.#audio.playing;
  }

  get position(): number {
    return this.#audio.position;
  }

  get playQueue(): PlayQueue {
    return this.#queue.playQueue;
  }

  /** The current track, as the library has it now. */
  get current(): Track | null {
    return this.#queue.current;
  }

  get queue(): readonly PlaybackQueueItem<Track>[] {
    return this.#queue.queue;
  }

  /** The index of the current entry in `queue`, or -1. */
  get currentIndex(): number {
    return this.#queue.currentIndex;
  }

  /** The entries that follow the current one, including the next pass while repeating. */
  get upcoming(): readonly PlaybackQueueItem<Track>[] {
    return this.#queue.upcoming;
  }

  get upcomingCount(): number {
    return this.#queue.upcomingCount;
  }

  /**
   * What to have on this device before its turn comes, whether or not tracks follow without a
   * gap. Null leaves it as it is: a track that is paused fetches nothing more.
   */
  get coming(): PlaybackMedia[] | null {
    if (!this.#session.ownsAudio || this.#queue.rendered || !this.current) {
      return [];
    }
    if (!this.playing) {
      return null;
    }
    // Repeat one comes back to the track that is here already.
    const coming = this.repeat === "one" ? [] : this.upcoming.slice(0, prefetchCount(navigator));
    return coming.flatMap(
      ({ track, index }) => this.#media(track, this.playQueue.entries[index]) ?? [],
    );
  }

  get shuffle(): boolean {
    return this.#queue.shuffle;
  }

  get repeat(): RepeatMode {
    return this.#queue.repeat;
  }

  get quality(): PlaybackQuality {
    return this.#device.quality;
  }

  get selectedVariantId(): string | null {
    return this.#device.selectedVariantId;
  }

  set selectedVariantId(value: string | null) {
    this.#device.selectedVariantId = value;
  }

  get deviceName(): string {
    return this.#device.deviceName;
  }

  get volume(): number {
    return this.#device.volume;
  }

  /** Sets up this page's audio backend. Playback starts paused, with nothing loaded. */
  async start(): Promise<void> {
    this.#session.beginStart(navigator.onLine);
    this.restoreStatus = "restoring";
    this.#device.useStoredVolume(this.hub.target === "local");
    this.#unwatchDevice?.();
    this.#unwatchDevice = this.#device.watchQuality(() => {
      void this.#audio.reloadCurrent();
    });
    await this.#audio.start(this.#host.client.scope, this.#device.localVolume);
    this.#metadata.watch({
      current: () => this.current,
      queue: () => this.queue,
      currentIndex: () => this.currentIndex,
      upcoming: () => this.upcoming,
      audio: () => this.#audio.backend,
      ownsAudio: () => this.#session.ownsAudio,
      media: (track) => this.#media(track),
      syncMediaSession: () => this.#updateMediaSession(),
    });
    this.#stopReserving?.();
    this.#stopReserving = $effect.root(() => {
      // Follows the queue, the modes, the settings and the library.
      $effect(() => {
        const next = this.#nextMedia();
        untrack(() => this.#audio.reserveNext(next));
      });
      $effect(() => {
        const { coming } = this;
        if (coming) {
          untrack(() => this.#audio.prefetch(coming));
        }
      });
      $effect(() => {
        const forward = !this.#session.ownsAudio;
        untrack(() => this.#audio.forwardControls(forward));
      });
    });
  }

  /** Restores device preferences; the cached queue is only used while offline. */
  async restore(): Promise<void> {
    await this.#restore();
    this.restoreStatus = "ready";
    void this.sendHistory();
  }

  /** Sends what this device played and the server does not have yet. */
  async sendHistory(): Promise<void> {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    // What stays unsent waits on this device for the next time.
    await sendPlays(this.#host.client, user.id).catch(() => {});
  }

  /** Ends the play under way and sends it, before signing out removes it from this device. */
  async finishHistory(): Promise<void> {
    this.#audio.endPlay("interrupted");
    await this.#recorder.settled();
    await this.sendHistory();
  }

  /** Joins the account's playback hub. */
  connect(): Promise<void> {
    return this.#session.connect(this.#queue.resolve);
  }

  /** Stops playing and forgets the queue when the user signs out. */
  clear(): void {
    this.#metadata.stop();
    this.#stopReserving?.();
    this.#stopReserving = null;
    this.#audio.clear();
    this.#session.clear();
    this.#queue.clear();
    this.restoreStatus = "ready";
  }

  // Controls. Each acts on this page's audio, or forwards a command to the playing device.

  /**
   * Plays a list from one of its tracks: the list becomes the queue, and the tracks after this
   * one follow it. `index` picks a specific occurrence when a track appears more than once.
   */
  async play(
    track: Track,
    context: readonly Track[] = this.#host.library.tracks,
    options: { index?: number; source?: PlaybackContext | null } = {},
  ) {
    if (this.#session.whenReady(() => this.play(track, context, options))) {
      return;
    }
    await this.#dispatch(buildPlayCommand(track, context, options));
  }

  async toggleTrack(
    track: Track,
    context: readonly Track[] = this.#host.library.tracks,
    options: { source?: PlaybackContext | null } = {},
  ) {
    if (this.#session.whenReady(() => this.toggleTrack(track, context, options))) {
      return;
    }
    if (this.current?.id !== track.id) {
      await this.play(track, context, options);
      return;
    }
    await this.toggle();
  }

  playNext() {
    return this.#dispatch({
      type: "next",
    });
  }

  playPrevious() {
    return this.#dispatch({
      type: "previous",
    });
  }

  /** Plays an entry of the queue without changing the queue's order. */
  skipTo(entryId: number) {
    return this.#dispatch({
      type: "skipToEntry",
      entryId,
    });
  }

  toggleShuffle() {
    void this.#dispatch({
      type: "setShuffle",
      shuffled: !this.shuffle,
    });
  }

  cycleRepeat() {
    const repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    void this.#dispatch({
      type: "setRepeat",
      repeat,
    });
  }

  async setQuality(value: string) {
    if (this.#device.setQuality(value)) {
      await this.#audio.reloadCurrent();
    }
  }

  /** Transfers playback to another device, keeping the current queue and position. */
  async transfer(deviceId: DeviceId) {
    this.hub.transfer(deviceId);
  }

  /** Sets a device's own volume, whether local or remote. */
  setDeviceVolume(deviceId: DeviceId, volume: number) {
    if (deviceId === this.hub.deviceId) {
      this.#setLocalVolume(volume);
      return;
    }
    this.#device.sendRemoteVolume(deviceId, volume, (id, level) => {
      this.#session.remote({
        type: "setVolume",
        deviceId: id,
        volume: level,
      });
    });
  }

  renameDevice(name: string) {
    const trimmed = this.#device.rename(name);
    if (trimmed) {
      this.hub.updateDevice({
        name: trimmed,
      });
    }
  }

  removeFromQueue(entryId: number) {
    void this.#dispatch({
      type: "removeEntries",
      entryIds: [entryId],
    });
  }

  /** Moves an entry to an index of the queue as it stands without it. */
  moveInQueue(entryId: number, to: number) {
    void this.#dispatch({
      type: "moveEntry",
      entryId,
      to,
    });
  }

  /** Removes everything after the current track. */
  clearQueue() {
    void this.#dispatch({
      type: "clearQueue",
    });
  }

  playNextAfterCurrent(track: Track) {
    this.enqueue([track], true);
  }

  /** Adds tracks right after the current one, or at the end of the user queue. */
  enqueue(tracks: readonly Track[], next: boolean) {
    if (!tracks.length) {
      return;
    }
    void this.#dispatch({
      type: "enqueue",
      trackIds: tracks.slice(0, COMMAND_TRACKS).map(({ id }) => id as TrackId),
      next,
    });
  }

  /** Turns shuffle on and starts playing the tracks from a random track. */
  async playShuffled(tracks: readonly Track[], source: PlaybackContext | null = null) {
    if (this.#session.whenReady(() => this.playShuffled(tracks, source))) {
      return;
    }
    const index = Math.floor(Math.random() * tracks.length);
    const first = tracks[index];
    if (!first) {
      return;
    }
    // Shuffled before it starts, so that the queue it starts is a shuffled one.
    if (!this.shuffle) {
      await this.#dispatch({
        type: "setShuffle",
        shuffled: true,
      });
    }
    await this.play(first, tracks, {
      index,
      source,
    });
  }

  async toggle() {
    if (this.#session.whenReady(() => this.toggle())) {
      return;
    }
    await this.#dispatch({
      type: this.playing ? "pause" : "play",
    });
  }

  seek(value: number) {
    this.#audio.position = value;
    void this.#dispatch({
      type: "seek",
      positionMs: Math.max(0, Math.round(value * 1000)),
    });
  }

  setVolume(value: number) {
    const local = this.#device.setSliderVolume(
      value,
      this.hub.remoteDevice?.deviceId ?? null,
      (deviceId, level) => {
        this.#session.remote({
          type: "setVolume",
          deviceId,
          volume: level,
        });
      },
    );
    if (local !== null) {
      this.#setLocalVolume(local);
    }
  }

  toggleMute() {
    this.setVolume(this.#device.nextMuteVolume());
  }

  /** Reads a track's comment and lyrics, cached per track version. */
  trackText(track: Track): Promise<TrackText> {
    return this.#metadata.trackText(track);
  }

  async #dispatch(command: PlaybackCommand) {
    if (this.#session.whenReady(() => this.#dispatch(command), true)) {
      return;
    }
    if (this.#session.controlled) {
      this.#session.remote(command);
      return;
    }
    await this.#session.schedule(() => executePlaybackCommand(this.#commandContext, command));
  }

  /** What the history keeps of the current entry; nothing while no one is signed in. */
  #playSubject(): PlaySubject | null {
    const { user, client } = this.#host;
    const track = this.current;
    if (!user || !track) {
      return null;
    }
    const { context } = this.playQueue;
    return {
      trackId: track.id as TrackId,
      albumId: (track.albumId as AlbumId | undefined) ?? null,
      trackTitle: track.title.slice(0, 512),
      artistName: track.artist.slice(0, 512),
      albumTitle: track.album.slice(0, 512) || null,
      durationMs: Math.round(track.duration * 1000),
      userQueued: currentEntry(this.playQueue)?.user ?? false,
      shuffled: this.shuffle,
      contextKind: context?.kind ?? null,
      contextId: context?.id ?? null,
      deviceId: storedDeviceId(client, user.id) as DeviceId,
      deviceKind: playbackDeviceKind(platform, navigator.userAgent),
    };
  }

  #showCurrentText() {
    this.#metadata.loadCurrentText(this.current, (trackId) => this.current?.id === trackId);
  }

  /** What to play for a track, as the given entry of the queue. */
  #media(track: Track, entry: QueueEntry | null = currentEntry(this.playQueue)) {
    return this.#metadata.media(track, {
      selectedVariantId: this.#device.selectedVariantId,
      quality: this.#device.quality,
      gain: playbackGain(
        track.loudness,
        this.#device.normalization,
        playsInAlbumOrder(this.playQueue.context, {
          shuffled: this.shuffle,
          userQueued: entry?.user ?? false,
        }),
      ),
    });
  }

  /** What to go straight on into when the current track ends, if anything. */
  #nextMedia(): PlaybackMedia | null {
    const { current } = this;
    if (!this.#device.gapless || !current || this.#queue.rendered || !this.#session.ownsAudio) {
      return null;
    }
    if (this.repeat === "one") {
      return this.#media(current) ?? null;
    }
    const { shared, ended } = this.#queue.advance();
    const entry = currentEntry(shared.queue);
    const track = entry && !ended ? this.#host.library.track(entry.trackId) : null;
    return (track && this.#media(track, entry)) ?? null;
  }

  #updateMediaSession() {
    this.#metadata.syncMediaSession(this.current, {
      isPlaying: () => this.playing,
      toggle: () => void this.toggle(),
      playNext: () => void this.playNext(),
      playPrevious: () => void this.playPrevious(),
      seek: (seconds) => this.seek(seconds),
    });
  }

  async #restore() {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    const saved = await loadSavedPlayer(this.#host.client, user.id, this.#queue.resolve);
    const alone = !this.#session.waitingForSession && !this.#session.controlled;
    if (alone && this.#queue.rendered) {
      // The hub cannot be reached: what the page came with plays elsewhere, if at all.
      this.#queue.clear();
      this.#audio.playing = false;
      this.#audio.position = 0;
      this.#device.activateLocal();
    }
    if (!saved) {
      return;
    }
    this.#device.adoptSavedVolume(saved.volume, this.hub.target === "local");
    await this.#audio.setVolume(this.#device.localVolume);
    if (!alone || this.#session.controlled) {
      return;
    }
    this.#queue.setShared(saved.shared);
    this.#queue.repeat = saved.repeat;
    this.#queue.shuffle = saved.shuffled;
    this.#showCurrentText();
    this.#audio.position = saved.position;
    await this.#audio.loadRestored(this.current, saved.position);
  }

  async #persist() {
    const user = this.#host.user;
    // Mirror updates must never overwrite the local volume or the offline cache.
    if (!user || !this.#session.ownsAudio || this.#queue.rendered) {
      return;
    }
    await savePlayerState(this.#host.client, user.id, {
      queue: this.#queue.wire,
      repeat: this.repeat,
      shuffled: this.shuffle,
      position: this.position,
      volume: this.#device.localVolume,
    });
  }

  #setLocalVolume(value: number) {
    this.#device.setLocalVolume(value, {
      isLocalTarget: this.hub.target === "local",
      onReport: (volume) => this.hub.updateDevice({ volume }),
    });
    void this.#audio.setVolume(value);
    void this.#persist();
  }
}

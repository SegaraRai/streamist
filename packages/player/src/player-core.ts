import type { Track } from "@streamist/client/library";
import type {
  PlaybackMedia,
  PlaybackOutput,
  RemotePlayback,
} from "@streamist/client/playback-backend";
import { LIMITS } from "@streamist/core/limits";
import {
  currentEntry,
  type PlayQueue,
  type PlaybackCommand,
  type PlaybackContext,
  type QueueEntry,
} from "@streamist/core/playback";
import type { AlbumId, DeviceId, TrackId } from "@streamist/core/primitives";
import { TEXT_MAX_LENGTH } from "@streamist/core/text";

import { PlayerAudio, type AudioCallbacks } from "./audio.ts";
import type { Cell } from "./cell.ts";
import {
  buildPlayCommand,
  executePlaybackCommand,
  onTrackEnded,
  playNextLocal,
  type CommandContext,
  type ListedTrack,
} from "./commands.ts";
import { PlayerDevice } from "./device.ts";
import type { PlayerCoreHost, PlayerEnvironment } from "./environment.ts";
import type { PlaybackHub } from "./hub.ts";
import { playbackGain, playsInAlbumOrder } from "./loudness.ts";
import { playbackMedia } from "./media.ts";
import { PlayerQueue, type RepeatMode } from "./queue.ts";
import { PlayRecorder, type PlaySubject } from "./recorder.ts";
import { PlayerSession } from "./session.ts";
import type { PlaybackQuality } from "./settings.ts";

export type RestoreStatus = "idle" | "restoring" | "ready" | "error";

/** What a source, such as an album, is to the queue: "other" when the queue was not started from it. */
export type SourceState = "playing" | "paused" | "other";

/** Sub-controllers exposed to subclasses such as `HostPlayer`. */
export interface PlayerParts {
  readonly queue: PlayerQueue;
  readonly device: PlayerDevice;
  readonly audio: PlayerAudio;
  readonly session: PlayerSession;
}

/** Derived backend synchronization hook polled by `follow()` or driven by UI effects. */
export interface PlayerFollower {
  /** Computes the current derived value. */
  read(): unknown;
  /** Pushes the most recently read value to the playback backend. */
  tell(): void;
}

function follower<Value>(read: () => Value, tell: (value: Value) => void): PlayerFollower {
  let value: Value;
  return {
    read: () => (value = read()),
    tell: () => tell(value),
  };
}

/**
 * Core playback coordinator for an account on this device: either plays audio locally or mirrors
 * and controls whichever remote device owns playback. Framework-agnostic; see `PlayerEnvironment`.
 *
 * Reactive state lives in `environment.cell()` containers so UI layers can subscribe to it.
 */
export class PlayerCore {
  protected readonly parts: PlayerParts;

  readonly #host: PlayerCoreHost;
  readonly #environment: PlayerEnvironment;
  readonly #queue: PlayerQueue;
  readonly #device: PlayerDevice;
  readonly #recorder: PlayRecorder;
  readonly #audio: PlayerAudio;
  readonly #session: PlayerSession;
  readonly #commandContext: CommandContext;
  readonly #restoreStatus: Cell<RestoreStatus>;
  #unwatchDevice: (() => void) | null = null;

  constructor(host: PlayerCoreHost, environment: PlayerEnvironment) {
    this.#host = host;
    this.#environment = environment;
    this.#restoreStatus = environment.cell<RestoreStatus>("idle");
    this.#queue = new PlayerQueue(() => this.#host.library, environment.cell);
    this.#device = new PlayerDevice(() => this.#host.device, environment.cell);
    this.#recorder = new PlayRecorder({
      subject: () => this.#playSubject(),
      latest: () => this.hub.session?.history[0] ?? null,
      hold: (id) => environment.holdPlay(id),
      save: async (play, open) => {
        const user = this.#host.user;
        if (user) {
          await environment.savePlay(user.id, play, open);
        }
      },
      onSaved: () => void this.sendHistory(),
    });
    const audio: AudioCallbacks = {
      current: () => this.current,
      prepareCurrent: () => this.#queue.prepareCurrent(),
      playQueue: () => this.playQueue,
      media: (track) => this.media(track),
      next: () => this.#nextMedia(),
      ownsAudio: () => this.#session.ownsAudio,
      lastPositionReport: () => this.#session.lastPositionReport,
      broadcast: (started) => this.#session.broadcast(started),
      persist: () => this.#persist(),
      syncMediaSession: () => this.updateSystemControls(),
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
        // When the OS cannot display remote playback, its media controls only see this device's
        // paused player and always send play, so treat play as a toggle in that case.
        if (!this.playing || (!this.#session.ownsAudio && !this.elsewhere)) {
          void this.toggle();
        }
      },
      onPauseRequested: () => {
        if (this.playing) {
          void this.toggle();
        }
      },
      onTransferRequested: (requested) => {
        const { hub } = this;
        const target = requested ?? hub.deviceId;
        const playing = this.#session.ownsAudio ? hub.deviceId : hub.remoteDevice?.deviceId;
        // The target device may have disconnected or already become active since it was listed.
        const device = hub.devices.find(({ deviceId }) => deviceId === target);
        if (device && device.deviceId !== playing) {
          void this.transfer(device.deviceId);
        }
      },
      onStopRequested: () => {
        const { hub } = this;
        if (!this.#session.ownsAudio && hub.deviceId) {
          hub.transfer(hub.deviceId, false);
        }
      },
      onSeekRequested: (seconds) => this.seek(seconds),
      onVolumeRequested: (volume) => this.setVolume(volume),
      onSkipFailed: () => playNextLocal(this.#commandContext, "failed"),
      onGiveUp: async () => {
        await this.#audio.stopAtCurrent("failed");
        environment.failed("unplayable");
      },
    };
    this.#audio = new PlayerAudio(environment, audio, this.#recorder);
    this.#commandContext = {
      queue: this.#queue,
      audio: this.#audio,
      libraryTracks: () => this.#host.library.tracks,
      markReady: () => {
        this.#restoreStatus.value = "ready";
      },
      onTrackChanged: () => this.trackChanged(),
      persist: () => this.#persist(),
      broadcast: () => this.#session.broadcast(),
      setLocalVolume: (volume) => this.#setLocalVolume(volume),
    };
    this.#session = new PlayerSession(environment, this.#queue, this.#device, this.#audio, {
      userId: () => this.#host.user?.id ?? null,
      onNotice: (notice) => this.#host.noticed(notice),
      onTrackChanged: () => this.trackChanged(),
      execute: (command) => executePlaybackCommand(this.#commandContext, command),
      restore: () => this.#restore(),
    });
    this.parts = {
      queue: this.#queue,
      device: this.#device,
      audio: this.#audio,
      session: this.#session,
    };
  }

  get restoreStatus(): RestoreStatus {
    return this.#restoreStatus.value;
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

  /**
   * Whether the queue was started from `source`, and if so, whether it plays. This stays the same
   * while a track that the user queued plays, since the rest of `source` follows it.
   */
  stateOf(source: PlaybackContext): SourceState {
    const { context } = this.#queue;
    if (context?.kind !== source.kind || context.id !== source.id) {
      return "other";
    }
    return this.playing ? "playing" : "paused";
  }

  /** Current track resolved from the library. */
  get current(): Track | null {
    return this.#queue.current;
  }

  /**
   * Upcoming tracks to prefetch while playing locally. Returns null while paused so existing
   * prefetch state is left unchanged.
   */
  get coming(): PlaybackMedia[] | null {
    if (!this.#session.ownsAudio || this.#queue.rendered || !this.current) {
      return [];
    }
    if (!this.playing) {
      return null;
    }
    // Under repeat-one, the next track is the currently loaded track.
    const coming =
      this.repeat === "one" ? [] : this.#queue.coming(this.#environment.prefetchCount());
    return coming.flatMap(
      ({ track, index }) => this.media(track, this.playQueue.entries[index]) ?? [],
    );
  }

  /** Other connected devices on this account capable of playback. */
  get outputs(): PlaybackOutput[] {
    return this.hub.devices
      .filter(({ deviceId, canPlay }) => canPlay && deviceId !== this.hub.deviceId)
      .map(({ deviceId, name, kind, volume }) => ({
        id: deviceId,
        name,
        kind,
        volume,
      }));
  }

  /** Remote playback metadata for system media controls when another device owns playback. */
  get elsewhere(): RemotePlayback | null {
    const { current, hub } = this;
    const state = hub.session?.state;
    const device = hub.remoteDevice;
    const entry = currentEntry(this.playQueue);
    if (this.#session.ownsAudio || this.#queue.rendered || !state || !device || !current) {
      return null;
    }
    const media = entry && this.media(current, entry);
    if (!media) {
      return null;
    }
    return {
      item: `elsewhere-${String(entry.id)}-${current.id}`,
      media,
      positionMs: state.positionMs,
      anchorAt: state.anchorAt - this.#hubAhead(),
      playing: this.playing,
      deviceId: device.deviceId,
      device: device.name,
      kind: device.kind,
      volume: device.volume,
    };
  }

  /** Estimated hub clock lead over local time (ms), quantized to 50 ms to avoid jitter. */
  #hubAhead(): number {
    return Math.round((this.hub.serverNow() - Date.now()) / 50) * 50;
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
    this.#session.beginStart(this.#environment.isOnline());
    this.#restoreStatus.value = "restoring";
    this.#device.useStoredVolume(this.hub.target === "local");
    this.#unwatchDevice?.();
    this.#unwatchDevice = this.#device.watchQuality(() => {
      void this.#audio.reloadCurrent();
    });
    await this.#audio.start(this.#device.localVolume);
  }

  /**
   * Backend synchronization hooks driven by reactive effects in UI pages, or manually via
   * `follow()` in headless hosts.
   */
  protected readonly followers: readonly PlayerFollower[] = [
    follower(
      () => this.#nextMedia(),
      (next) => this.#audio.reserveNext(next),
    ),
    follower(
      () => this.coming,
      (coming) => {
        if (coming) {
          this.#audio.prefetch(coming);
        }
      },
    ),
    follower(
      () => ({
        forward: !this.#session.ownsAudio,
        remote: this.elsewhere,
      }),
      ({ forward, remote }) => this.#audio.forwardControls(forward, remote),
    ),
    follower(
      () => this.outputs,
      (outputs) => this.#audio.offerOutputs(outputs),
    ),
  ];
  readonly #followed: (string | undefined)[] = [];

  /** Pushes any changed follower outputs to the backend; call after state mutations in headless hosts. */
  follow(): void {
    for (const [index, each] of this.followers.entries()) {
      const value = JSON.stringify(each.read());
      if (value !== this.#followed[index]) {
        this.#followed[index] = value;
        each.tell();
      }
    }
  }

  /** Restores device preferences; the cached queue is only used while offline. */
  async restore(): Promise<void> {
    await this.#restore();
    this.#restoreStatus.value = "ready";
    void this.sendHistory();
  }

  /** Marks restore as failed if initial library or player data could not be loaded. */
  restoreFailed(): void {
    if (this.restoreStatus !== "ready") {
      this.#restoreStatus.value = "error";
    }
  }

  /** Uploads pending local play history records to the server. */
  async sendHistory(): Promise<void> {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    // Unsent records remain persisted locally for the next retry.
    await this.#environment.sendPlays(user.id).catch(() => {});
  }

  /** Finalizes the active play record and flushes play history (e.g. before sign-out). */
  async finishHistory(): Promise<void> {
    this.#audio.endPlay("interrupted");
    await this.#recorder.settled();
    await this.#environment.finishPlay?.().catch(() => {});
    await this.sendHistory();
  }

  /** Joins the account's playback hub. */
  connect(): Promise<void> {
    return this.#session.connect(this.#queue.resolve);
  }

  /** Stops playback and clears the queue on sign-out. */
  clear(): void {
    this.#audio.clear();
    this.#session.clear();
    this.#queue.clear();
    this.#restoreStatus.value = "ready";
  }

  // Controls. Each acts on this page's audio, or forwards a command to the playing device.

  /**
   * Plays a list from one of its tracks: the list becomes the queue, and the tracks after this
   * one follow it. `index` picks a specific occurrence when a track appears more than once.
   */
  async play(
    track: ListedTrack,
    context: readonly ListedTrack[] = this.#host.library.tracks,
    options: { index?: number; source?: PlaybackContext | null } = {},
  ) {
    if (this.#session.whenReady(() => this.play(track, context, options))) {
      return;
    }
    await this.#dispatch(buildPlayCommand(track, context, options));
  }

  async toggleTrack(
    track: ListedTrack,
    context: readonly ListedTrack[] = this.#host.library.tracks,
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

  /** Pauses or resumes the queue if it was started from `source`, and calls `start` otherwise. */
  async toggleSource(source: PlaybackContext, start: () => Promise<void>): Promise<void> {
    if (this.#session.whenReady(() => this.toggleSource(source, start))) {
      return;
    }
    await (this.stateOf(source) === "other" ? start() : this.toggle());
  }

  /** Executes a playback command locally or forwards it to the active remote device. */
  command(command: PlaybackCommand): Promise<void> {
    return this.#dispatch(command);
  }

  playNext() {
    return this.#dispatch({
      type: "next",
    });
  }

  /**
   * Goes back to the previous track. A track past its first seconds restarts instead, unless
   * `restart` is false.
   */
  playPrevious({ restart = true }: { restart?: boolean } = {}) {
    return this.#dispatch({
      type: "previous",
      ...(restart ? {} : { restart }),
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

  playNextAfterCurrent(track: ListedTrack) {
    this.enqueue([track], true);
  }

  /** Adds tracks right after the current one, or at the end of the user queue. */
  enqueue(tracks: readonly ListedTrack[], next: boolean) {
    if (!tracks.length) {
      return;
    }
    void this.#dispatch({
      type: "enqueue",
      trackIds: tracks.slice(0, LIMITS.playlistTracks).map(({ id }) => id as TrackId),
      next,
    });
  }

  /** Turns shuffle on and starts playing the tracks from a random track. */
  async playShuffled(tracks: readonly ListedTrack[], source: PlaybackContext | null = null) {
    if (this.#session.whenReady(() => this.playShuffled(tracks, source))) {
      return;
    }
    const index = Math.floor(Math.random() * tracks.length);
    const first = tracks[index];
    if (!first) {
      return;
    }
    // Enable shuffle before starting playback so the newly created queue is shuffled.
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

  async #dispatch(command: PlaybackCommand) {
    if (this.#session.whenReady(() => this.#dispatch(command), true)) {
      return;
    }
    // Execute locally when this connection owns playback instead of round-tripping through the hub,
    // which would also stall on a silently dropped socket.
    if (this.#session.controlled && !this.hub.isPlayer) {
      this.#session.remote(command);
      return;
    }
    await this.#session.schedule(() => executePlaybackCommand(this.#commandContext, command));
  }

  /** Builds the play-history metadata for the current track, or null when signed out. */
  #playSubject(): PlaySubject | null {
    const { user } = this.#host;
    const track = this.current;
    if (!user || !track) {
      return null;
    }
    const { context } = this.playQueue;
    return {
      trackId: track.id as TrackId,
      albumId: (track.albumId as AlbumId | undefined) ?? null,
      trackTitle: track.title.slice(0, TEXT_MAX_LENGTH),
      artistName: track.artist.slice(0, TEXT_MAX_LENGTH),
      albumTitle: track.album.slice(0, TEXT_MAX_LENGTH) || null,
      durationMs: Math.round(track.duration * 1000),
      userQueued: currentEntry(this.playQueue)?.user ?? false,
      shuffled: this.shuffle,
      contextKind: context?.kind ?? null,
      contextId: context?.id ?? null,
      deviceId: this.#environment.deviceId(user.id),
      deviceKind: this.#environment.deviceKind,
    };
  }

  /** Hook called whenever the active queue entry changes. */
  protected trackChanged(): void {}

  /** Resolves the `PlaybackMedia` for `track` using the given queue entry's normalization context. */
  protected media(track: Track, entry: QueueEntry | null = currentEntry(this.playQueue)) {
    return playbackMedia(track, {
      offlineUrl: this.#environment.offlineUrl(track.id),
      artworkOverride: this.#environment.readyArtwork(track),
      locale: this.#host.user?.locale,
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

  /** Returns the next track's `PlaybackMedia` for gapless preloading, or null if unavailable. */
  #nextMedia(): PlaybackMedia | null {
    const { current } = this;
    if (!this.#device.gapless || !current || this.#queue.rendered || !this.#session.ownsAudio) {
      return null;
    }
    if (this.repeat === "one") {
      return this.media(current) ?? null;
    }
    const { shared, ended } = this.#queue.advance();
    const entry = currentEntry(shared.queue);
    const track = entry && !ended ? this.#host.library.track(entry.trackId) : null;
    return (track && this.media(track, entry)) ?? null;
  }

  protected updateSystemControls(): void {
    this.#environment.showInSystemControls(this.current, {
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
    const saved = await this.#environment.loadPlayer(
      user.id,
      this.#queue.resolve,
      this.#queue.prepareWire,
    );
    const alone = !this.#session.waitingForSession && !this.#session.controlled;
    if (alone && this.#queue.rendered) {
      // Hub is unreachable; clear the SSR-seeded remote state before restoring local state.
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
    this.trackChanged();
    this.#audio.position = saved.position;
    await this.#queue.prepareCurrent();
    await this.#audio.loadRestored(this.current, saved.position);
  }

  async #persist() {
    const user = this.#host.user;
    // Mirror updates must never overwrite the local volume or the offline cache.
    if (!user || !this.#session.ownsAudio || this.#queue.rendered) {
      return;
    }
    await this.#environment.savePlayer(user.id, {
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

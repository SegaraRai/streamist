import { msg } from "@lingui/core/macro";
import type { Track } from "@streamist/client";
import type {
  PlaybackMedia,
  PlaybackOutput,
  RemotePlayback,
} from "@streamist/client/playback-backend";
import {
  currentEntry,
  type AlbumId,
  type DeviceId,
  type PlayQueue,
  type PlaybackCommand,
  type PlaybackContext,
  type QueueEntry,
  type TrackId,
} from "@streamist/core";

import { playbackGain, playsInAlbumOrder } from "#lib/playback/loudness.ts";
import type { PlaybackHub } from "#lib/playback/playback-hub.svelte.ts";
import { playbackMedia } from "#lib/playback/playback-media.ts";
import type { PlaybackQuality } from "#lib/settings/device-settings.ts";

import { PlayerAudio, type AudioCallbacks } from "./audio.svelte.ts";
import type { Cell } from "./cell.ts";
import {
  COMMAND_TRACKS,
  buildPlayCommand,
  executePlaybackCommand,
  onTrackEnded,
  playNextLocal,
  type CommandContext,
  type ListedTrack,
} from "./commands.ts";
import { PlayerDevice } from "./device.svelte.ts";
import type { PlayerCoreHost, PlayerEnvironment } from "./environment.ts";
import { PlayerQueue, type RepeatMode } from "./queue.svelte.ts";
import { PlayRecorder, type PlaySubject } from "./recorder.ts";
import { PlayerSession } from "./session.svelte.ts";

export type RestoreStatus = "idle" | "restoring" | "ready" | "error";

/** The pieces of the player, for what is built on it. */
export interface PlayerParts {
  readonly queue: PlayerQueue;
  readonly device: PlayerDevice;
  readonly audio: PlayerAudio;
  readonly session: PlayerSession;
}

/** Something that the player's state implies and the backend has to be told. */
export interface PlayerFollower {
  /** What it is now. */
  read(): unknown;
  /** Tells the backend what `read` last answered. */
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
 * The account's playback on this device: it either plays audio itself, or mirrors and steers
 * whichever device is playing. It knows nothing of a page; see `PlayerEnvironment`.
 *
 * Its state is in the cells of its environment, so that a page can follow it. What is only shown
 * belongs to the page.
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
        // Where the system cannot show what plays elsewhere, it knows only this device's player,
        // which stands still, and always offers to play: the one button starts and stops then.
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
        const playing = this.#session.ownsAudio ? hub.deviceId : hub.session?.activeDeviceId;
        // It may have gone, or play already, since the system listed it.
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
        this.#host.error = msg`This track could not be played.`;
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
      setError: (error) => {
        this.#host.error = error;
      },
      onLibraryChanged: (revision) => this.#host.libraryChanged(revision),
      onJobsChanged: () => this.#host.jobsChanged(),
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

  /** The current track, as the library has it now. */
  get current(): Track | null {
    return this.#queue.current;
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
    const coming =
      this.repeat === "one" ? [] : this.#queue.coming(this.#environment.prefetchCount());
    return coming.flatMap(
      ({ track, index }) => this.media(track, this.playQueue.entries[index]) ?? [],
    );
  }

  /** The account's other devices that can play. */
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

  /** What another device plays, as far as this one can show it. */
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

  /** How far the hub's clock is ahead of this one, in steps that reading it twice cannot change. */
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
   * What the backend must follow: the queue, the modes, the settings and the library. A page runs
   * each as an effect; where there are none, `follow` does it.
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

  /** Tells the backend what changed since the last call. To be called after every change. */
  follow(): void {
    for (const [index, follower] of this.followers.entries()) {
      const value = JSON.stringify(follower.read());
      if (value !== this.#followed[index]) {
        this.#followed[index] = value;
        follower.tell();
      }
    }
  }

  /** Restores device preferences; the cached queue is only used while offline. */
  async restore(): Promise<void> {
    await this.#restore();
    this.#restoreStatus.value = "ready";
    void this.sendHistory();
  }

  /** What the player needs could not be read, so there is nothing to restore. */
  restoreFailed(): void {
    if (this.restoreStatus !== "ready") {
      this.#restoreStatus.value = "error";
    }
  }

  /** Sends what this device played and the server does not have yet. */
  async sendHistory(): Promise<void> {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    // What stays unsent waits on this device for the next time.
    await this.#environment.sendPlays(user.id).catch(() => {});
  }

  /** Ends the play under way and sends it, before signing out removes it from this device. */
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

  /** Stops playing and forgets the queue when the user signs out. */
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
    track: Track,
    context: readonly ListedTrack[] = this.#host.library.tracks,
    options: { index?: number; source?: PlaybackContext | null } = {},
  ) {
    if (this.#session.whenReady(() => this.play(track, context, options))) {
      return;
    }
    await this.#dispatch(buildPlayCommand(track, context, options));
  }

  async toggleTrack(
    track: Track,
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

  /** Does what a command says, here or on the device that plays. */
  command(command: PlaybackCommand): Promise<void> {
    return this.#dispatch(command);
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

  async #dispatch(command: PlaybackCommand) {
    if (this.#session.whenReady(() => this.#dispatch(command), true)) {
      return;
    }
    // The player obeys at once: the hub would only send the command back, or not at all on a
    // connection that has silently died.
    if (this.#session.controlled && !this.hub.isPlayer) {
      this.#session.remote(command);
      return;
    }
    await this.#session.schedule(() => executePlaybackCommand(this.#commandContext, command));
  }

  /** What the history keeps of the current entry; nothing while no one is signed in. */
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
      trackTitle: track.title.slice(0, 512),
      artistName: track.artist.slice(0, 512),
      albumTitle: track.album.slice(0, 512) || null,
      durationMs: Math.round(track.duration * 1000),
      userQueued: currentEntry(this.playQueue)?.user ?? false,
      shuffled: this.shuffle,
      contextKind: context?.kind ?? null,
      contextId: context?.id ?? null,
      deviceId: this.#environment.deviceId(user.id),
      deviceKind: this.#environment.deviceKind,
    };
  }

  /** Another track may be current now. */
  protected trackChanged(): void {}

  /** What to play for a track, as the given entry of the queue. */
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

  /** What to go straight on into when the current track ends, if anything. */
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
    const saved = await this.#environment.loadPlayer(user.id, this.#queue.resolve);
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
    this.trackChanged();
    this.#audio.position = saved.position;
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

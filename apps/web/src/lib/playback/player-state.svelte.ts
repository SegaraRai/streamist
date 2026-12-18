import { browser } from "$app/env";
import { msg } from "@lingui/core/macro";
import { createPlaybackBackend, type PlaybackBackend } from "@streamist/client/playback";
import {
  createPlaybackPresentationModel,
  transitionPlaybackPresentation,
  type PlaybackPresentationMode,
  type PlaybackPresentationSnapshot,
  type PlaybackSourceContext,
} from "@streamist/client/playback-presentation";
import {
  DEFAULT_VOLUME,
  playbackPositionMs,
  type DeviceId,
  type PlaybackCommand,
  type PlaybackSession,
  type PlaybackState,
  type TrackId,
  type User,
} from "@streamist/core";

import { getTrackText, deviceId as storedDeviceId, type TrackText } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";
import { rememberTrack } from "#lib/library/history.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { defaultPlaybackDeviceName, playbackDeviceKind } from "#lib/playback/device.ts";
import { updateMediaSession } from "#lib/playback/media-session.ts";
import { PlaybackConnect } from "#lib/playback/playback-connect.ts";
import { PlaybackHub } from "#lib/playback/playback-hub.svelte.ts";
import { playbackMedia } from "#lib/playback/playback-media.ts";
import {
  storedPlaybackQuality,
  storePlaybackQuality,
  type PlaybackQuality,
} from "#lib/settings/device-settings.ts";
import type { Track } from "#lib/types.ts";
import { platform } from "#platform/client";

const DEVICE_NAME_KEY = "streamist:playback-device-name";
const FIXTURE_DEVICE_ID = "0198ad68-0e00-7000-8000-00000000f001";
/** How often the playing device re-anchors its position while nothing else changes. */
const POSITION_REPORT_MILLIS = 30_000;

/** What the player needs from the app it belongs to. */
export interface PlayerHost {
  readonly client: ClientContext;
  readonly user: User | null;
  readonly library: LibraryState;
  readonly offline: OfflineState;
  error: UiMessage | null;
  /** Another device or page changed the library; see `PlaybackConnectHandlers.onLibrary`. */
  libraryChanged(revision: number | null): void;
  /** The account's imports moved on; see `PlaybackConnectHandlers.onJobs`. */
  jobsChanged(): void;
}

function shuffled<T>(values: readonly T[]): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index--) {
    const target = Math.floor(Math.random() * (index + 1));
    const current = result[index];
    const replacement = result[target];
    if (current !== undefined && replacement !== undefined) {
      result[index] = replacement;
      result[target] = current;
    }
  }
  return result;
}

/**
 * The account's playback as this page shows and controls it. This page plays itself, or shows and
 * steers the device that plays.
 */
export class PlayerState {
  restoreStatus = $state<"idle" | "restoring" | "ready" | "error">("idle");
  queue = $state<Track[]>([]);
  current = $state<Track | null>(null);
  playing = $state(false);
  presentationMode = $state<PlaybackPresentationMode>("compact");
  panelView = $state<"now-playing" | "queue" | "history">("now-playing");
  viewTransitionTarget = $state<"player" | "sidebar" | null>(null);
  returnUrl = $state<string | null>(null);
  sourceContext = $state<PlaybackSourceContext>({
    kind: "library",
    title: "Your library",
  });
  shuffle = $state(false);
  repeat = $state<"off" | "all" | "one">("off");
  quality = $state<PlaybackQuality>("auto");
  selectedVariantId = $state<string | null>(null);
  deviceName = $state("");
  position = $state(0);
  volume = $state(DEFAULT_VOLUME);

  readonly hub: PlaybackHub = new PlaybackHub({
    device: () => ({
      deviceId: this.hub.deviceId as DeviceId,
      name: this.deviceName,
      kind: playbackDeviceKind(platform, navigator.userAgent),
      canPlay: true,
      volume: this.#localVolume,
    }),
    onChange: () => this.#followTarget(),
    onActivate: (session, command) => void this.#activated(session, command),
    onDeactivate: () => {
      if (this.#audio && !this.#audio.paused) {
        void this.#audio.pause();
      }
    },
    onCommand: (command) => void this.#runCommand(command),
    onLibrary: (revision) => {
      this.#host.libraryChanged(revision);
    },
    onJobs: () => {
      this.#host.jobsChanged();
    },
  });

  readonly presentation = createPlaybackPresentationModel<Track>({
    snapshot: () => this.#presentationSnapshot(),
    actions: {
      play: (track, context) => this.play(track, context),
      toggle: () => this.toggle(),
      playNext: () => this.playNext(),
      playPrevious: () => this.playPrevious(),
      seek: (positionSeconds) => this.seek(positionSeconds),
      setVolume: (volume) => this.setVolume(volume),
      toggleShuffle: () => this.toggleShuffle(),
      cycleRepeat: () => this.cycleRepeat(),
      moveInQueue: (from, to) => this.moveInQueue(from, to),
      removeFromQueue: (trackId) => this.removeFromQueue(trackId),
      playNextAfterCurrent: (track) => this.playNextAfterCurrent(track),
      transition: (transition) => {
        this.presentationMode = transitionPlaybackPresentation(this.presentationMode, transition);
      },
    },
  });

  readonly #host: PlayerHost;
  #audio: PlaybackBackend | null = null;
  #lastPersist = 0;
  #localVolume = DEFAULT_VOLUME;
  /** What unmuting goes back to. */
  #audibleVolume = DEFAULT_VOLUME;
  #applyingRemotePlayback = false;
  #mirrorTimer: ReturnType<typeof setInterval> | null = null;
  #volumeReportTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #remoteVolumes = new Map<DeviceId, { volume: number }>();
  #lastPositionReport = 0;
  #previousTarget: PlaybackHub["target"] = "local";
  #trackTexts = new Map<string, Promise<TrackText>>();
  #currentText = $state<(TrackText & { trackId: string }) | null>(null);

  constructor(host: PlayerHost) {
    this.#host = host;
  }

  get queueOpen(): boolean {
    return this.presentationMode === "desktop-panel";
  }

  set queueOpen(open: boolean) {
    this.presentationMode = open ? "desktop-panel" : "compact";
  }

  /** Sets up this page's audio. Playback starts paused, with nothing loaded. */
  async start(): Promise<void> {
    this.restoreStatus = "restoring";
    this.quality = storedPlaybackQuality();
    this.deviceName =
      localStorage.getItem(this.#host.client.key(DEVICE_NAME_KEY)) ??
      defaultPlaybackDeviceName(
        playbackDeviceKind(platform, navigator.userAgent),
        navigator.userAgent,
      );
    const audio = await createPlaybackBackend(this.#host.client.scope);
    this.#audio = audio;
    await audio.setVolume(this.#localVolume);
    // While another device plays, this page shows that device's playback, not its own audio.
    audio.addEventListener("timeupdate", () => {
      if (this.hub.target === "local") {
        this.position = audio.positionSeconds;
        if (Date.now() - this.#lastPersist > 5_000) {
          this.#lastPersist = Date.now();
          void this.#persist();
        }
        if (Date.now() - this.#lastPositionReport > POSITION_REPORT_MILLIS) {
          this.#broadcast();
        }
      }
    });
    audio.addEventListener("ended", () => {
      void this.#onEnded();
    });
    audio.addEventListener("nexttrack", () => {
      void this.playNext();
    });
    audio.addEventListener("previoustrack", () => {
      void this.playPrevious();
    });
    audio.addEventListener("play", () => {
      if (this.hub.target === "local") {
        this.playing = true;
        this.#broadcast();
      }
    });
    const stopped = () => {
      if (this.hub.target === "local") {
        this.playing = false;
        void this.#persist();
        this.#broadcast();
      }
    };
    audio.addEventListener("pause", stopped);
    audio.addEventListener("error", stopped);
  }

  /** Brings back the queue, track and position this page last had, then marks the player ready. */
  async restore(): Promise<void> {
    await this.#restore();
    this.restoreStatus = "ready";
  }

  async #restore() {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    const saved = await databaseFor(this.#host.client, user.id).player.get("player");
    if (!saved) {
      return;
    }
    const library = this.#host.library;
    this.queue = library.tracksFor(saved.queueIds);
    this.current = library.tracks.find((track) => track.id === saved.currentId) ?? null;
    this.#showCurrentText();
    this.position = saved.position;
    this.volume = saved.volume;
    this.#localVolume = saved.volume;
    if (this.#audio) {
      await this.#audio.setVolume(saved.volume);
      if (this.current?.audioUrl) {
        const media = this.#media(this.current);
        if (media) {
          await this.#audio.load(media, saved.position);
        }
      }
    }
  }

  /** Joins the account's playback hub. */
  async connect(): Promise<void> {
    const library = this.#host.library;
    const user = this.#host.user;
    const fixture = library.source === "fixture";
    if (!fixture && !user) {
      return;
    }
    // Fixture pages have no account; one fixed device stands for the browser.
    const deviceId = (
      user ? storedDeviceId(this.#host.client, user.id) : FIXTURE_DEVICE_ID
    ) as DeviceId;
    await this.hub.connect(deviceId, async (handlers) =>
      fixture
        ? (await import("#preview")).fixturePlaybackLink(
            handlers,
            library.tracks.map(({ id }) => id as TrackId),
          )
        : new PlaybackConnect(this.#host.client, handlers),
    );
  }

  /** Stops playing and forgets the queue: the user signed out. */
  clear(): void {
    this.hub.disconnect();
    if (this.#audio) {
      void this.#audio.clear();
    }
    this.current = null;
    this.queue = [];
    this.restoreStatus = "ready";
  }

  /** Starts over with nothing played, for another fixture library. */
  reset(): void {
    if (this.#audio) {
      void this.#audio.clear();
    }
    this.hub.disconnect();
    this.current = null;
    this.queue = [];
    this.playing = false;
    this.position = 0;
    this.selectedVariantId = null;
    this.presentationMode = "compact";
    this.panelView = "now-playing";
  }

  // Controls. Each acts on this page's audio, or asks the device that plays.

  async play(track: Track, context: readonly Track[] = this.#host.library.tracks) {
    const tail = context.filter((candidate) => candidate.id !== track.id);
    const queue = [track, ...(this.shuffle ? shuffled(tail) : tail)];
    if (this.hub.target === "remote") {
      this.#remote({
        type: "playTracks",
        trackIds: queue.slice(0, 10_000).map(({ id }) => id as TrackId),
        index: 0,
      });
      return;
    }
    await this.#playQueue(queue, 0);
  }

  async toggleTrack(track: Track, context: readonly Track[] = this.#host.library.tracks) {
    if (this.current?.id !== track.id) {
      await this.play(track, context);
      return;
    }
    await this.toggle();
  }

  async playNext() {
    if (this.hub.target !== "local") {
      this.#remote({
        type: "next",
      });
      return;
    }
    await this.#playNextLocal();
  }

  async playPrevious() {
    if (this.hub.target !== "local") {
      this.#remote({
        type: "previous",
      });
      return;
    }
    await this.#playPreviousLocal();
  }

  /** Plays a track of the queue and leaves the order of the queue as it is. */
  async skipTo(track: Track) {
    const index = this.queue.findIndex(({ id }) => id === track.id);
    if (index < 0) {
      return;
    }
    if (this.hub.target === "remote") {
      // A command carries a limited number of tracks: the ones around this track if need be.
      const start = index < 10_000 ? 0 : index;
      this.#remote({
        type: "playTracks",
        trackIds: this.queue.slice(start, start + 10_000).map(({ id }) => id as TrackId),
        index: index - start,
      });
      return;
    }
    await this.#startTrack(track);
  }

  toggleShuffle() {
    if (this.hub.target !== "local") {
      this.#remote({
        type: "setShuffle",
        shuffled: !this.shuffle,
      });
      return;
    }
    this.#setShuffleLocal(!this.shuffle);
  }

  cycleRepeat() {
    const repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    if (this.hub.target !== "local") {
      this.#remote({
        type: "setRepeat",
        repeat,
      });
      return;
    }
    this.#setRepeatLocal(repeat);
  }

  async setQuality(value: string) {
    if (value !== "auto" && value !== "low" && value !== "high") {
      return;
    }
    this.quality = value;
    storePlaybackQuality(value);
    if (!this.current || !this.#audio || this.hub.target !== "local") {
      return;
    }
    const wasPlaying = !this.#audio.paused;
    const position = this.#audio.positionSeconds;
    const media = this.#media(this.current);
    if (!media) {
      return;
    }
    await this.#audio.load(media, position);
    if (wasPlaying) {
      await this.#audio.play();
    }
  }

  /** Plays on a device: this one keeps the queue and position of the device that played. */
  async transfer(deviceId: DeviceId) {
    if (deviceId !== this.hub.deviceId) {
      this.hub.transfer(deviceId);
      return;
    }
    if (this.hub.target !== "local") {
      await this.#takeOver(this.playing);
    }
  }

  /** Sets a device's own volume, wherever it is. */
  setDeviceVolume(deviceId: DeviceId, volume: number) {
    if (deviceId === this.hub.deviceId) {
      this.#setLocalVolume(volume);
      return;
    }
    this.#sendRemoteVolume(deviceId, volume);
  }

  /**
   * Sends a slider's values to another device at most ten times a second, ending with the last:
   * the hub closes a connection that floods it.
   */
  #sendRemoteVolume(deviceId: DeviceId, volume: number) {
    const pending = this.#remoteVolumes.get(deviceId);
    if (pending) {
      pending.volume = volume;
      return;
    }
    this.#remote({
      type: "setVolume",
      deviceId,
      volume,
    });
    const next = { volume };
    this.#remoteVolumes.set(deviceId, next);
    setTimeout(() => {
      this.#remoteVolumes.delete(deviceId);
      if (next.volume !== volume) {
        this.#sendRemoteVolume(deviceId, next.volume);
      }
    }, 100);
  }

  renameDevice(name: string) {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) {
      return;
    }
    this.deviceName = trimmed;
    localStorage.setItem(this.#host.client.key(DEVICE_NAME_KEY), trimmed);
    this.hub.updateDevice({ name: trimmed });
  }

  removeFromQueue(trackId: string) {
    if (this.hub.target !== "local") {
      const index = this.queue.findIndex(({ id }) => id === trackId);
      if (index >= 0) {
        this.#remote({
          type: "removeFromQueue",
          index,
        });
      }
      return;
    }
    this.#removeFromQueueLocal(trackId);
  }

  moveInQueue(from: number, to: number) {
    if (this.hub.target !== "local") {
      this.#remote({
        type: "moveInQueue",
        from,
        to,
      });
      return;
    }
    this.#moveInQueueLocal(from, to);
  }

  playNextAfterCurrent(track: Track) {
    this.enqueue([track], true);
  }

  /** Adds tracks right after the current one, or at the end of the queue. */
  enqueue(tracks: readonly Track[], next: boolean) {
    if (!tracks.length) {
      return;
    }
    if (this.hub.target !== "local") {
      this.#remote({
        type: "enqueue",
        trackIds: tracks.slice(0, 10_000).map(({ id }) => id as TrackId),
        next,
      });
      return;
    }
    this.#enqueueLocal(tracks, next);
  }

  /** Turns shuffle on and plays the tracks in a new random order. */
  async playShuffled(tracks: readonly Track[]) {
    const queue = shuffled(tracks);
    if (!queue[0]) {
      return;
    }
    if (!this.shuffle) {
      this.toggleShuffle();
    }
    await this.play(queue[0], queue);
  }

  async toggle() {
    const target = this.hub.target;
    if (target === "remote" || (target === "tab" && this.playing)) {
      this.#remote({
        type: this.playing ? "pause" : "play",
      });
      return;
    }
    if (target === "tab") {
      // Pressing play in a tab plays in that tab.
      await this.#takeOver(true);
      return;
    }
    await this.#toggleLocal();
  }

  seek(value: number) {
    if (this.hub.target !== "local") {
      this.position = value;
      this.#remote({
        type: "seek",
        positionMs: Math.max(0, Math.round(value * 1000)),
      });
      return;
    }
    this.#seekLocal(value);
  }

  setVolume(value: number) {
    if (this.volume > 0) {
      this.#audibleVolume = this.volume;
    }
    const remote = this.hub.remoteDevice;
    if (remote) {
      this.volume = value;
      this.#sendRemoteVolume(remote.deviceId, value);
      return;
    }
    this.#setLocalVolume(value);
  }

  toggleMute() {
    this.setVolume(this.volume > 0 ? 0 : this.#audibleVolume);
  }

  /** Shows a view of the playback panel, or closes the panel where it already shows it. */
  togglePanel(view: "now-playing" | "queue") {
    if (this.queueOpen && this.panelView === view) {
      this.queueOpen = false;
      return;
    }
    this.panelView = view;
    this.queueOpen = true;
  }

  /**
   * Reads a track's comment and lyrics, once per track version: the library snapshot leaves them
   * out.
   */
  trackText(track: Track): Promise<TrackText> {
    const key = `${track.id}@${track.updatedAt ?? ""}`;
    let text = this.#trackTexts.get(key);
    if (!text) {
      text = getTrackText(this.#host.client, track.id);
      text.catch(() => this.#trackTexts.delete(key));
      this.#trackTexts.set(key, text);
    }
    return text;
  }

  #showCurrentText() {
    const track = this.current;
    if (!track || this.#currentText?.trackId === track.id) {
      return;
    }
    this.trackText(track).then(
      (text) => {
        if (this.current?.id === track.id) {
          this.#currentText = {
            trackId: track.id,
            ...text,
          };
        }
      },
      // Lyrics are optional: offline or failed reads leave the panel without them.
      () => {},
    );
  }

  async #persist() {
    const user = this.#host.user;
    // While another device plays, this page keeps the playback it last had itself.
    if (!user || this.hub.target !== "local") {
      return;
    }
    await databaseFor(this.#host.client, user.id).player.put({
      key: "player",
      queueIds: this.queue.map(({ id }) => id),
      currentId: this.current?.id ?? null,
      position: this.position,
      volume: this.#localVolume,
    });
  }

  #offlineUrl(track: Track): string | undefined {
    return this.#host.offline.urlFor(track.id);
  }

  #media(track: Track) {
    return playbackMedia(track, {
      offlineUrl: this.#offlineUrl(track),
      selectedVariantId: this.selectedVariantId,
      quality: this.quality,
      locale: this.#host.user?.locale,
    });
  }

  #updateMediaSession() {
    if (!browser || !this.current) {
      return;
    }
    updateMediaSession(this.current, {
      play: () => void this.#audio?.play(),
      pause: () => {
        if (this.#audio) {
          void this.#audio.pause();
        }
      },
      nextTrack: () => void this.playNext(),
      previousTrack: () => void this.playPrevious(),
      seekTo: (seconds) => this.seek(seconds),
    });
  }

  // Playback on this page. Every method below acts on this page's own audio.

  async #onEnded() {
    if (this.repeat === "one" && this.current) {
      await this.#startTrack(this.current);
      return;
    }
    await this.playNext();
  }

  async #startTrack(track: Track) {
    this.current = track;
    this.#showCurrentText();
    this.position = 0;
    const media = this.#media(track);
    if (this.#audio && media) {
      await this.#audio.load(media);
      await this.#audio.play();
    } else {
      this.playing = false;
    }
    this.#updateMediaSession();
    const user = this.#host.user;
    if (user) {
      rememberTrack(this.#host.client, track.id, user.id);
    }
    await this.#persist();
    this.#broadcast();
  }

  async #playQueue(queue: readonly Track[], index: number) {
    const track = queue[index];
    if (!track) {
      return;
    }
    this.restoreStatus = "ready";
    this.queue = [...queue];
    this.position = 0;
    await this.#startTrack(track);
  }

  async #playNextLocal() {
    if (!this.current || this.queue.length === 0) {
      return;
    }
    const currentIndex = this.queue.findIndex((track) => track.id === this.current?.id);
    const nextIndex = currentIndex + 1;
    if (nextIndex >= this.queue.length && this.repeat === "off") {
      // The queue is done: it waits at the start of its last track, ready to play again.
      if (this.#audio) {
        await this.#audio.pause();
      }
      this.playing = false;
      this.#seekLocal(0);
      await this.#persist();
      return;
    }
    const next = this.queue[nextIndex % this.queue.length];
    if (next) {
      await this.#startTrack(next);
    }
  }

  async #playPreviousLocal() {
    if (!this.current || this.queue.length === 0) {
      return;
    }
    const currentIndex = this.queue.findIndex((track) => track.id === this.current?.id);
    if (this.position > 5) {
      this.#seekLocal(0);
      return;
    }
    const previous = this.queue[(currentIndex - 1 + this.queue.length) % this.queue.length];
    if (previous) {
      await this.#startTrack(previous);
    }
  }

  #enqueueLocal(tracks: readonly Track[], next: boolean) {
    const ids = new Set(tracks.map(({ id }) => id));
    this.queue = this.queue.filter(({ id }) => !ids.has(id));
    const index = !next
      ? this.queue.length
      : this.current
        ? Math.max(0, this.queue.findIndex(({ id }) => id === this.current?.id) + 1)
        : 0;
    this.queue.splice(index, 0, ...tracks);
    this.queue = [...this.queue];
    void this.#persist();
    this.#broadcast();
  }

  #setShuffleLocal(shuffle: boolean) {
    if (shuffle === this.shuffle) {
      return;
    }
    this.shuffle = shuffle;
    if (this.current) {
      const remaining = this.queue.filter(({ id }) => id !== this.current?.id);
      this.queue = [this.current, ...(this.shuffle ? shuffled(remaining) : remaining)];
    }
    void this.#persist();
    this.#broadcast();
  }

  #setRepeatLocal(repeat: "off" | "all" | "one") {
    this.repeat = repeat;
    void this.#persist();
    this.#broadcast();
  }

  #removeFromQueueLocal(trackId: string) {
    this.queue = this.queue.filter((track) => track.id !== trackId);
    void this.#persist();
    this.#broadcast();
  }

  #moveInQueueLocal(from: number, to: number) {
    const next = [...this.queue];
    const [track] = next.splice(from, 1);
    if (!track) {
      return;
    }
    next.splice(to, 0, track);
    this.queue = next;
    void this.#persist();
    this.#broadcast();
  }

  async #toggleLocal(play?: boolean) {
    if (!this.current) {
      const first = this.#host.library.tracks[0];
      if (first && play !== false) {
        await this.play(first);
      }
    } else if (this.#audio) {
      if (this.#audio.paused && play !== false) {
        await this.#audio.play();
      } else if (!this.#audio.paused && play !== true) {
        await this.#audio.pause();
      }
    }
  }

  #seekLocal(value: number) {
    if (this.#audio) {
      void this.#audio.seek(value);
    }
    this.position = value;
    this.#broadcast();
  }

  #setLocalVolume(value: number) {
    this.#localVolume = value;
    if (this.hub.target === "local") {
      this.volume = value;
    }
    if (this.#audio) {
      void this.#audio.setVolume(value);
    }
    void this.#persist();
    // A slider sends many values; the other devices need the last.
    if (this.#volumeReportTimer) {
      clearTimeout(this.#volumeReportTimer);
    }
    this.#volumeReportTimer = setTimeout(() => {
      this.#volumeReportTimer = null;
      this.hub.updateDevice({ volume: this.#localVolume });
    }, 300);
  }

  /** Runs a command another device sent to this page. */
  async #runCommand(command: PlaybackCommand) {
    const library = this.#host.library;
    switch (command.type) {
      case "play":
        await this.#toggleLocal(true);
        return;
      case "pause":
        await this.#toggleLocal(false);
        return;
      case "seek":
        this.#seekLocal(command.positionMs / 1000);
        return;
      case "next":
        await this.#playNextLocal();
        return;
      case "previous":
        await this.#playPreviousLocal();
        return;
      case "playTracks": {
        const queue = library.tracksFor(command.trackIds);
        const index = queue.findIndex(({ id }) => id === command.trackIds[command.index]);
        await this.#playQueue(queue, Math.max(0, index));
        return;
      }
      case "setRepeat":
        this.#setRepeatLocal(command.repeat);
        return;
      case "setShuffle":
        this.#setShuffleLocal(command.shuffled);
        return;
      case "enqueue":
        this.#enqueueLocal(library.tracksFor(command.trackIds), command.next);
        return;
      case "removeFromQueue": {
        const track = this.queue[command.index];
        if (track) {
          this.#removeFromQueueLocal(track.id);
        }
        return;
      }
      case "moveInQueue":
        this.#moveInQueueLocal(command.from, command.to);
        return;
      case "setVolume":
        this.#setLocalVolume(command.volume);
        return;
    }
  }

  // The account's other devices.

  /** Sends a command to the device that plays. */
  #remote(command: PlaybackCommand) {
    if (!this.hub.linked) {
      return;
    }
    void this.hub.command(command).then((error) => {
      if (error === "offline") {
        this.#host.error = msg`The playing device could not be reached.`;
      } else if (error) {
        this.#host.error = msg`No device is playing.`;
      }
    });
  }

  /** Plays the account's playback on this page from where it stands, and claims it. */
  async #takeOver(play: boolean) {
    const state = this.hub.session?.state;
    if (!state || !this.hub.linked) {
      await this.#toggleLocal(play);
      return;
    }
    const positionMs = playbackPositionMs(state, this.hub.serverNow());
    this.#previousTarget = "local";
    this.#stopMirror();
    await this.#applyPlaybackState({ ...state, positionMs, playing: play });
    this.hub.reportState(this.#playbackState(), true);
  }

  /** The hub made this page the player: take the session's playback, then run the command. */
  async #activated(session: PlaybackSession, command: PlaybackCommand | null) {
    const state = session.state;
    this.#stopMirror();
    this.#previousTarget = "local";
    // After a dropped connection this page still plays what the session holds: keep it.
    const resumed = command === null && state !== null && state.currentTrackId === this.current?.id;
    if (state && this.hub.linked && !resumed) {
      await this.#applyPlaybackState({
        ...state,
        positionMs: playbackPositionMs(state, this.hub.serverNow()),
      });
    }
    this.volume = this.#localVolume;
    if (command) {
      await this.#runCommand(command);
    }
    this.#broadcast();
  }

  /** Shows the playing device's playback while another one plays, and this page's otherwise. */
  #followTarget() {
    const target = this.hub.target;
    if (target !== "local") {
      this.#mirror();
    } else if (this.#previousTarget !== "local") {
      // The other device stopped playing: this page shows its own playback again, paused where
      // the account's playback stood.
      this.#stopMirror();
      this.volume = this.#localVolume;
      const state = this.hub.session?.state;
      if (state && this.hub.linked && !this.hub.isPlayer) {
        void this.#applyPlaybackState({
          ...state,
          positionMs: playbackPositionMs(state, this.hub.serverNow()),
          playing: false,
        });
      }
    }
    this.#previousTarget = target;
  }

  #mirror() {
    const state = this.hub.session?.state;
    if (this.#audio && !this.#audio.paused) {
      void this.#audio.pause();
    }
    this.volume = this.hub.remoteDevice?.volume ?? this.volume;
    if (!state || !this.hub.linked) {
      this.playing = false;
      this.#stopMirror();
      return;
    }
    const library = this.#host.library;
    if (state.currentTrackId !== this.current?.id) {
      this.current = library.tracks.find(({ id }) => id === state.currentTrackId) ?? null;
      this.#showCurrentText();
    }
    this.queue = library.tracksFor(state.queueIds);
    this.playing = state.playing;
    this.repeat = state.repeat;
    this.shuffle = state.shuffled;
    const tick = () => {
      const positionMs = playbackPositionMs(state, this.hub.serverNow());
      this.position = Math.min(positionMs / 1000, this.current?.duration ?? Infinity);
    };
    tick();
    this.#stopMirror();
    if (state.playing) {
      this.#mirrorTimer = setInterval(tick, 500);
    }
  }

  #stopMirror() {
    if (this.#mirrorTimer) {
      clearInterval(this.#mirrorTimer);
      this.#mirrorTimer = null;
    }
  }

  #playbackState(): PlaybackState {
    return {
      currentTrackId: (this.current?.id ?? null) as TrackId | null,
      queueIds: this.queue.slice(0, 10_000).map(({ id }) => id as TrackId),
      positionMs: Math.max(0, Math.round(this.position * 1000)),
      playing: this.playing,
      repeat: this.repeat,
      shuffled: this.shuffle,
    };
  }

  async #applyPlaybackState(state: PlaybackState) {
    this.#applyingRemotePlayback = true;
    try {
      const library = this.#host.library;
      this.queue = library.tracksFor(state.queueIds);
      this.current =
        library.tracks.find(({ id }) => id === state.currentTrackId) ?? this.queue[0] ?? null;
      this.#showCurrentText();
      this.position = state.positionMs / 1000;
      this.repeat = state.repeat;
      this.shuffle = state.shuffled;
      this.playing = state.playing;
      if (this.#audio) {
        const media = this.current ? this.#media(this.current) : undefined;
        if (media && this.#audio.source !== new URL(media.source, location.href).href) {
          await this.#audio.load(media, this.position);
        } else {
          await this.#audio.seek(this.position);
        }
        if (state.playing) {
          // A browser may refuse to start without a gesture here: the other devices must then
          // see this one paused, not playing on from where it took over.
          await this.#audio.play().catch(() => {
            this.playing = false;
          });
        } else {
          await this.#audio.pause();
        }
      }
      this.#updateMediaSession();
    } finally {
      this.#applyingRemotePlayback = false;
    }
  }

  /**
   * Tells the other devices what this page plays. A page that is not the player speaks only when
   * it starts playing by itself, which makes it the player.
   */
  #broadcast() {
    if (!this.hub.linked || this.#applyingRemotePlayback || this.hub.target === "remote") {
      return;
    }
    if (!this.hub.isPlayer && !this.playing) {
      return;
    }
    this.#lastPositionReport = Date.now();
    this.hub.reportState(this.#playbackState(), !this.hub.isPlayer);
  }

  #presentationSnapshot(): PlaybackPresentationSnapshot<Track> {
    const current = this.current;
    return {
      current,
      queue: this.queue,
      sourceContext: this.sourceContext,
      artwork: current?.artwork ?? null,
      positionSeconds: this.position,
      durationSeconds: current?.duration ?? 0,
      playing: this.playing,
      volume: this.volume,
      lyrics: (this.#currentText?.trackId === current?.id && this.#currentText?.lyrics) || null,
      credits: current?.credits ?? [],
      offline: Boolean(current && this.#offlineUrl(current)),
      outputDevice: {
        id: "default",
        label: "This device",
        kind: this.#audio?.kind ?? "browser",
      },
      shuffle: this.shuffle,
      repeat: this.repeat,
      mode: this.presentationMode,
    };
  }
}

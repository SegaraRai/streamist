import { browser } from "$app/env";
import { msg } from "@lingui/core/macro";
import { createPlaybackBackend, type PlaybackBackend } from "@streamist/client/playback";
import {
  createPlaybackPresentationModel,
  transitionPlaybackPresentation,
  type PlaybackPresentationMode,
  type PlaybackPresentationSnapshot,
  type PlaybackQueueItem,
  type PlaybackSourceContext,
} from "@streamist/client/playback-presentation";
import {
  DEFAULT_VOLUME,
  EMPTY_SHARED_QUEUE,
  PlaybackQueueSchema,
  contextStartTime,
  currentEntry,
  editSharedQueue,
  isReferencedContext,
  nextSharedQueue,
  playbackPositionMs,
  previousSharedQueue,
  referencedContextTrackIds,
  removeFromSharedQueue,
  sharedQueueFromWire,
  skipSharedQueue,
  startSharedQueue,
  type ContextResolver,
  type DeviceId,
  type PlayQueue,
  type PlaybackCommand,
  type PlaybackContext,
  type PlaybackSession,
  type PlaybackState,
  type QueueEdit,
  type SharedQueue,
  type TrackId,
  type User,
} from "@streamist/core";
import { untrack } from "svelte";

import { createFixturePlaybackLink, fixturesEnabled } from "#fixtures/playback";
import { getTrackText, deviceId as storedDeviceId, type TrackText } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { ArtworkPrefetcher } from "#lib/playback/artwork-prefetch.ts";
import { defaultPlaybackDeviceName, playbackDeviceKind } from "#lib/playback/device.ts";
import { updateMediaSession } from "#lib/playback/media-session.ts";
import { PlaybackConnect } from "#lib/playback/playback-connect.ts";
import { PlaybackHub } from "#lib/playback/playback-hub.svelte.ts";
import { playbackMedia } from "#lib/playback/playback-media.ts";
import { queueNeighbors } from "#lib/playback/queue-neighbors.ts";
import {
  storePlaybackQuality,
  storedPlaybackQuality,
  type PlaybackQuality,
} from "#lib/settings/device-settings.ts";
import type { Track } from "#lib/types.ts";
import { platform } from "#platform/client";

const DEVICE_NAME_KEY = "streamist:playback-device-name";
/** How often the playing device re-anchors its position while nothing else changes. */
const POSITION_REPORT_MILLIS = 30_000;
/** Previous restarts the track rather than going back once it has played this long. */
const RESTART_AFTER_SECONDS = 3;
/** Tracks that fail one after another before playback gives up rather than skipping on. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** The most tracks a command carries. */
const COMMAND_TRACKS = 10_000;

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

/**
 * The account's playback as this page shows and controls it. This page plays itself, or shows and
 * steers the device that plays.
 */
export class PlayerState {
  /** The queue this page plays, or the playing device's while another one plays. */
  #shared = $state.raw<SharedQueue>(EMPTY_SHARED_QUEUE);

  restoreStatus = $state<"idle" | "restoring" | "ready" | "error">("idle");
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
    onDevicesChanged: () => {
      if (this.hub.remoteDevice && Date.now() >= this.#remoteVolumeLeadsUntil) {
        this.volume = this.hub.remoteDevice.volume ?? this.volume;
      }
    },
    onChange: () => {
      this.#followTarget();
    },
    onActivate: (session, command) => {
      this.#schedule(() => this.#activated(session, command));
    },
    onDeactivate: () => {
      if (this.#audio && !this.#audio.paused) {
        void this.#audio.pause();
      }
    },
    onCommand: (command) => {
      this.#schedule(() => this.#runCommand(command), command.type === "setVolume");
    },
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
      moveInQueue: (entryId, to) => this.moveInQueue(entryId, to),
      removeFromQueue: (entryId) => this.removeFromQueue(entryId),
      playNextAfterCurrent: (track) => this.playNextAfterCurrent(track),
      transition: (transition) => {
        this.presentationMode = transitionPlaybackPresentation(this.presentationMode, transition);
      },
    },
  });

  /** Opens the full player over the page; set while the player bar shows. */
  openFullPlayer: (() => void) | null = null;
  /** Puts the full player away; set while it shows. */
  dismissFullPlayer: (() => void) | null = null;

  readonly #host: PlayerHost;
  /** The queue's entries whose tracks the library has, and where the current one stands. */
  readonly #items = $derived.by(() => {
    const library = this.#host.library;
    const items: PlaybackQueueItem<Track>[] = [];
    let currentIndex = -1;
    this.playQueue.entries.forEach((entry, index) => {
      const track = library.track(entry.trackId);
      if (track) {
        if (index === this.playQueue.current) {
          currentIndex = items.length;
        }
        items.push({
          entryId: entry.id,
          track,
          user: entry.user,
          index,
        });
      }
    });
    return {
      items,
      currentIndex,
    };
  });

  #failures = 0;
  /** The track whose metadata the system controls show, as last shown. */
  #shownMetadata: {
    trackId: string;
    key: string;
  } | null = null;
  #stopFollowingMetadata: (() => void) | null = null;
  #audio: PlaybackBackend | null = null;
  #lastPersist = 0;
  #localVolume = DEFAULT_VOLUME;
  /** What unmuting goes back to. */
  #audibleVolume = DEFAULT_VOLUME;
  #applyingRemotePlayback = false;
  #mirrorTimer: ReturnType<typeof setInterval> | null = null;
  #volumeReportTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #remoteVolumes = new Map<DeviceId, { volume: number }>();
  /**
   * Until when this page's slider leads the playing device's volume: its reports trail the values
   * sent, and taking them while the slider moves would pull it back.
   */
  #remoteVolumeLeadsUntil = 0;
  #lastPositionReport = 0;
  #operations = Promise.resolve();
  #pendingStart: (() => Promise<void>) | null = null;
  #waitingForSession = true;
  #whenReady(start: () => Promise<void>) {
    if (!this.#waitingForSession || !navigator.onLine) {
      return false;
    }
    this.#pendingStart = start;
    return true;
  }

  #epoch = 0;

  #schedule(operation: () => Promise<void>, deviceOnly = false) {
    const epoch = this.#epoch;
    this.#operations = this.#operations
      .then(async () => {
        if (epoch !== this.#epoch || (!deviceOnly && !this.hub.isPlayer)) {
          return;
        }
        await operation();
      })
      .catch(() => {
        if (epoch !== this.#epoch) {
          return;
        }
        this.playing = false;
        this.#broadcast();
        this.#host.error = msg`This track could not be played.`;
      });
  }

  get #controlled() {
    return this.hub.connection === "connected";
  }
  get #ownsAudio() {
    return !this.#controlled || this.hub.isPlayer;
  }
  #trackTexts = new Map<string, Promise<TrackText>>();
  #currentText = $state<(TrackText & { trackId: string }) | null>(null);
  readonly #artworkPrefetcher = new ArtworkPrefetcher();

  constructor(host: PlayerHost) {
    this.#host = host;
  }

  get playQueue(): PlayQueue {
    return this.#shared.queue;
  }

  /** The current track, as the library has it now. */
  get current(): Track | null {
    const entry = currentEntry(this.playQueue);
    return entry ? this.#host.library.track(entry.trackId) : null;
  }

  get queue(): readonly PlaybackQueueItem<Track>[] {
    return this.#items.items;
  }

  /** The index of the current entry in `queue`, or -1. */
  get currentIndex(): number {
    return this.#items.currentIndex;
  }

  get queueOpen(): boolean {
    return this.presentationMode === "desktop-panel";
  }

  set queueOpen(open: boolean) {
    this.presentationMode = open ? "desktop-panel" : "compact";
  }

  /** Sets up this page's audio. Playback starts paused, with nothing loaded. */
  async start(): Promise<void> {
    this.#waitingForSession = navigator.onLine;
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
    this.#stopFollowingMetadata?.();
    this.#stopFollowingMetadata = $effect.root(() => {
      $effect(() => {
        this.#followMetadata();
      });
    });
    await audio.setVolume(this.#localVolume);
    // While another device plays, this page shows that device's playback, not its own audio.
    audio.addEventListener("timeupdate", () => {
      if (this.#ownsAudio) {
        this.position = audio.positionSeconds;
        if (audio.positionSeconds > 0) {
          this.#failures = 0;
        }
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
      if (this.#ownsAudio) {
        void this.#onEnded();
      }
    });
    audio.addEventListener("nexttrack", () => {
      void this.playNext();
    });
    audio.addEventListener("previoustrack", () => {
      void this.playPrevious();
    });
    audio.addEventListener("play", () => {
      if (!this.#ownsAudio) {
        void audio.pause();
        return;
      }
      if (!audio.paused) {
        this.playing = true;
        this.#broadcast();
      }
    });
    const stopped = () => {
      if (this.#ownsAudio && audio.paused) {
        this.playing = false;
        void this.#persist();
        this.#broadcast();
      }
    };
    audio.addEventListener("pause", stopped);
    audio.addEventListener("error", () => {
      if (this.#ownsAudio && this.playing) {
        // A track that cannot play is skipped, as when it fails to load.
        void this.#skipFailed();
        return;
      }
      stopped();
    });
  }

  /** Restore device preferences. A cached queue is only authoritative offline. */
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
    this.volume = saved.volume;
    this.#localVolume = saved.volume;
    await this.#audio?.setVolume(saved.volume);
    if (this.#waitingForSession || this.#controlled) {
      return;
    }
    const wire = PlaybackQueueSchema.safeParse(saved.queue);
    this.#shared = wire.success
      ? sharedQueueFromWire(wire.data, this.#resolve)
      : startSharedQueue(
          { context: null, trackIds: (saved.queueIds ?? []) as TrackId[] },
          { index: 0, trackId: (saved.currentId ?? null) as TrackId | null },
          { shuffle: false, resolve: this.#resolve },
        );
    this.repeat = saved.repeat ?? "off";
    this.shuffle = saved.shuffled ?? false;
    this.#showCurrentText();
    this.position = saved.position;
    if (this.#audio) {
      const current = this.current;
      const media = current ? this.#media(current) : undefined;
      if (media) {
        await this.#audio.load(media, saved.position);
      }
    }
  }

  /** Joins the account's playback hub. */
  async connect(): Promise<void> {
    const library = this.#host.library;
    const user = this.#host.user;
    if (!user) {
      return;
    }
    const deviceId = storedDeviceId(this.#host.client, user.id) as DeviceId;
    await this.hub.connect(deviceId, (handlers) => {
      const fixtureLink = createFixturePlaybackLink(
        handlers,
        library.tracks.map(({ id }) => id as TrackId),
        this.#resolve,
      );
      return Promise.resolve(fixtureLink ?? new PlaybackConnect(this.#host.client, handlers));
    });
  }

  /** Stops playing and forgets the queue: the user signed out. */
  clear(): void {
    this.#epoch++;
    this.#stopMirror();
    this.#pendingStart = null;
    this.hub.disconnect();
    if (this.#audio) {
      void this.#audio.clear();
    }
    this.#shared = EMPTY_SHARED_QUEUE;
    this.restoreStatus = "ready";
  }

  // Controls. Each acts on this page's audio, or asks the device that plays.

  /**
   * Plays a list from one of its tracks: the list becomes the queue, and the tracks after this
   * one follow it. `index` picks the occurrence of a track the list has more than once.
   */
  async play(
    track: Track,
    context: readonly Track[] = this.#host.library.tracks,
    options: {
      index?: number;
      source?: PlaybackContext | null;
    } = {},
  ) {
    if (this.#whenReady(() => this.play(track, context, options))) {
      return;
    }
    let tracks = context;
    let index = options.index ?? context.findIndex(({ id }) => id === track.id);
    if (context[index]?.id !== track.id) {
      tracks = [track, ...context];
      index = 0;
    }
    const source = options.source ?? null;
    if (isReferencedContext(source) && source) {
      // Every device builds this context from its library: only its name and the track go.
      if (this.#controlled) {
        this.#remote({
          type: "playContext",
          context: source,
          index,
          trackId: track.id as TrackId,
        });
        return;
      }
      this.restoreStatus = "ready";
      this.#setShared(
        startSharedQueue(
          { context: source },
          { index, trackId: track.id as TrackId },
          { shuffle: this.shuffle, resolve: this.#resolve, startedAt: this.#startedAt() },
        ),
      );
      await this.#startCurrent();
      return;
    }
    // A command carries a limited number of tracks: the ones from this track on if need be.
    const start = index < COMMAND_TRACKS ? 0 : index;
    const trackIds = tracks.slice(start, start + COMMAND_TRACKS).map(({ id }) => id as TrackId);
    if (this.#controlled) {
      this.#remote({
        type: "playTracks",
        trackIds,
        index: index - start,
        context: source,
      });
      return;
    }
    this.restoreStatus = "ready";
    this.#setShared(
      startSharedQueue(
        { context: source, trackIds },
        { index: index - start },
        { shuffle: this.shuffle, resolve: this.#resolve, startedAt: this.#startedAt() },
      ),
    );
    await this.#startCurrent();
  }

  async toggleTrack(
    track: Track,
    context: readonly Track[] = this.#host.library.tracks,
    options: {
      source?: PlaybackContext | null;
    } = {},
  ) {
    if (this.#whenReady(() => this.toggleTrack(track, context, options))) {
      return;
    }
    if (this.current?.id !== track.id) {
      await this.play(track, context, options);
      return;
    }
    await this.toggle();
  }

  async playNext() {
    if (this.#controlled) {
      this.#remote({
        type: "next",
      });
      return;
    }
    await this.#playNextLocal();
  }

  async playPrevious() {
    if (this.#controlled) {
      this.#remote({
        type: "previous",
      });
      return;
    }
    await this.#playPreviousLocal();
  }

  /** Plays an entry of the queue and leaves the order of the queue as it is. */
  async skipTo(entryId: number) {
    if (this.#controlled) {
      this.#remote({ type: "skipToEntry", entryId });
      return;
    }
    const shared = skipSharedQueue(this.#shared, entryId);
    if (shared) {
      this.#setShared(shared);
      await this.#startCurrent();
    }
  }

  toggleShuffle() {
    if (this.#controlled) {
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
    if (this.#controlled) {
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
    if (!this.current || !this.#audio || !this.#ownsAudio) {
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
    this.hub.transfer(deviceId);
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

  removeFromQueue(entryId: number) {
    if (this.#controlled) {
      this.#remote({ type: "removeEntries", entryIds: [entryId] });
      return;
    }
    void this.#removeEntriesLocal([entryId]);
  }

  /** Moves an entry to an index of the queue as it stands without it. */
  moveInQueue(entryId: number, to: number) {
    if (this.#controlled) {
      this.#remote({ type: "moveEntry", entryId, to });
      return;
    }
    this.#edit({
      type: "move",
      entryId,
      to,
    });
  }

  /** Removes everything after the current track. */
  clearQueue() {
    if (this.#controlled) {
      this.#remote({ type: "clearQueue" });
      return;
    }
    this.#edit({
      type: "clear",
    });
  }

  playNextAfterCurrent(track: Track) {
    this.enqueue([track], true);
  }

  /** Adds tracks right after the current one, or at the end of the queue. */
  enqueue(tracks: readonly Track[], next: boolean) {
    if (!tracks.length) {
      return;
    }
    if (this.#controlled) {
      this.#remote({
        type: "enqueue",
        trackIds: tracks.slice(0, COMMAND_TRACKS).map(({ id }) => id as TrackId),
        next,
      });
      return;
    }
    this.#edit({
      type: "enqueue",
      trackIds: tracks.map(({ id }) => id as TrackId),
      next,
    });
  }

  /** Turns shuffle on and plays the tracks in a random order. */
  async playShuffled(tracks: readonly Track[], source: PlaybackContext | null = null) {
    if (this.#whenReady(() => this.playShuffled(tracks, source))) {
      return;
    }
    const index = Math.floor(Math.random() * tracks.length);
    const first = tracks[index];
    if (!first) {
      return;
    }
    if (!this.shuffle) {
      this.toggleShuffle();
    }
    await this.play(first, tracks, { index, source });
  }

  async toggle() {
    if (this.#whenReady(() => this.toggle())) {
      return;
    }
    if (this.#controlled) {
      this.#remote({ type: this.playing ? "pause" : "play" });
      return;
    }
    await this.#toggleLocal();
  }

  seek(value: number) {
    if (this.#controlled) {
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
      this.#remoteVolumeLeadsUntil = Date.now() + 1_000;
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
    // Mirror updates must never overwrite the local volume or the offline cache.
    if (!user || !this.#ownsAudio) {
      return;
    }
    await databaseFor(this.#host.client, user.id).player.put({
      key: "player",
      queue: this.#shared.wire,
      repeat: this.repeat,
      shuffled: this.shuffle,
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
      artworkOverride: this.#artworkPrefetcher.convertedFor(track),
      selectedVariantId: this.selectedVariantId,
      quality: this.quality,
      locale: this.#host.user?.locale,
    });
  }

  /**
   * Keeps the system's media controls in step with the current track while it plays, as when its
   * album gets new artwork: a new track shows its metadata as it loads.
   */
  #followMetadata() {
    const track = this.current;
    if (!track) {
      this.#shownMetadata = null;
      return;
    }
    const neighbors = queueNeighbors(this.queue, this.currentIndex, {
      repeat: this.repeat,
      shuffle: this.shuffle,
    });
    const convertForSmtc =
      platform === "native" &&
      typeof navigator !== "undefined" &&
      /Windows/iu.test(navigator.userAgent);
    const key = JSON.stringify([track.title, track.artist, track.album, track.artwork?.id ?? null]);
    const shown = this.#shownMetadata;
    this.#shownMetadata = {
      trackId: track.id,
      key,
    };
    untrack(() => {
      this.#artworkPrefetcher.prefetch([track, neighbors.next?.track, neighbors.previous?.track], {
        convertForSmtc,
        onConverted: (convertedId) => {
          const active = this.current;
          if (!active || !this.#ownsAudio || active.artwork?.id !== convertedId) {
            return;
          }
          const media = this.#media(active);
          const audio = this.#audio;
          if (media && audio && audio.source === new URL(media.source, location.href).href) {
            void audio.updateMetadata(media).catch(() => {});
          }
        },
      });
    });
    if (!shown || shown.trackId !== track.id || shown.key === key) {
      return;
    }
    untrack(() => {
      if (!this.#ownsAudio) {
        return;
      }
      this.#updateMediaSession();
      const media = this.#media(track);
      const audio = this.#audio;
      if (media && audio && audio.source === new URL(media.source, location.href).href) {
        void audio.updateMetadata(media).catch(() => {});
      }
    });
  }

  #updateMediaSession() {
    if (!browser || !this.current) {
      return;
    }
    updateMediaSession(this.current, {
      play: () => {
        if (!this.playing) {
          void this.toggle();
        }
      },
      pause: () => {
        if (this.playing) {
          void this.toggle();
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
      await this.#startCurrent();
      return;
    }
    await this.#playNextLocal();
  }

  /** Builds a referenced context, such as the whole library, from this device's library. */
  readonly #resolve: ContextResolver = (context, startedAt) =>
    referencedContextTrackIds(this.#host.library.tracks, context, startedAt);

  #startedAt(): string {
    return contextStartTime(this.#host.library.tracks);
  }

  #setShared(shared: SharedQueue) {
    this.#shared = shared;
    this.#showCurrentText();
  }

  /** Changes the queue without changing what plays; an edit the queue has no room for is dropped. */
  #edit(edit: QueueEdit) {
    const shared = editSharedQueue(this.#shared, edit);
    if (!shared) {
      return;
    }
    this.#setShared(shared);
    void this.#persist();
    this.#broadcast();
  }

  /** Plays the current entry from its start. */
  async #startCurrent() {
    const track = this.current;
    this.position = 0;
    const media = track ? this.#media(track) : undefined;
    if (!track || !media || !this.#audio) {
      // A track the library lost or that has no audio yet is skipped.
      if (track || currentEntry(this.playQueue)) {
        await this.#skipFailed();
      } else {
        this.playing = false;
      }
      return;
    }
    const epoch = this.#epoch;
    try {
      await this.#audio.load(media);
      if (epoch !== this.#epoch || track.id !== this.current?.id) {
        return;
      }
      await this.#audio.play();
    } catch {
      if (epoch === this.#epoch) {
        await this.#skipFailed();
      }
      return;
    }
    if (epoch !== this.#epoch || track.id !== this.current?.id) {
      return;
    }
    this.playing = !this.#audio.paused;
    this.#updateMediaSession();
    this.#broadcast(crypto.randomUUID());
    await this.#persist();
  }

  /** Moves past a track that cannot play, until several in a row have failed. */
  async #skipFailed() {
    if (fixturesEnabled) {
      // Preview libraries have no audio: the track waits paused, as a real one would play.
      this.playing = false;
      this.#updateMediaSession();
      this.#broadcast();
      return;
    }
    this.#failures++;
    if (this.#failures >= MAX_CONSECUTIVE_FAILURES || this.playQueue.entries.length <= 1) {
      this.#failures = 0;
      await this.#stopAt(this.#shared);
      this.#host.error = msg`This track could not be played.`;
      return;
    }
    await this.#playNextLocal();
  }

  /** Waits paused at the start of the current entry of a queue, ready to play. */
  async #stopAt(shared: SharedQueue) {
    this.#setShared(shared);
    this.playing = false;
    this.position = 0;
    const track = this.current;
    const media = track ? this.#media(track) : undefined;
    if (this.#audio) {
      await this.#audio.pause();
      if (media) {
        await this.#audio.load(media, 0).catch(() => {});
      }
    }
    this.#updateMediaSession();
    await this.#persist();
    this.#broadcast();
  }

  async #playNextLocal() {
    if (!currentEntry(this.playQueue)) {
      return;
    }
    const { shared, ended } = nextSharedQueue(this.#shared, {
      repeat: this.repeat,
      shuffle: this.shuffle,
      resolve: this.#resolve,
    });
    if (ended) {
      // The queue is done: it waits at its start, and play plays it again.
      await this.#stopAt(shared);
      return;
    }
    this.#setShared(shared);
    await this.#startCurrent();
  }

  async #playPreviousLocal() {
    if (!currentEntry(this.playQueue)) {
      return;
    }
    const previous = previousSharedQueue(this.#shared);
    if (this.position > RESTART_AFTER_SECONDS || !previous) {
      this.#seekLocal(0);
      return;
    }
    this.#setShared(previous);
    await this.#startCurrent();
  }

  #setShuffleLocal(shuffle: boolean) {
    if (shuffle === this.shuffle) {
      return;
    }
    this.shuffle = shuffle;
    this.#edit({ type: "shuffle", on: shuffle });
  }

  #setRepeatLocal(repeat: "off" | "all" | "one") {
    this.repeat = repeat;
    void this.#persist();
    this.#broadcast();
  }

  async #removeEntriesLocal(entryIds: readonly number[]) {
    const removed = removeFromSharedQueue(this.#shared, entryIds);
    if (!removed) {
      return;
    }
    const { shared, currentRemoved } = removed;
    if (!currentRemoved) {
      this.#setShared(shared);
      void this.#persist();
      this.#broadcast();
      return;
    }
    if (this.playing && currentEntry(shared.queue)) {
      this.#setShared(shared);
      await this.#startCurrent();
    } else {
      await this.#stopAt(shared);
    }
  }

  async #toggleLocal(play?: boolean) {
    if (!this.current) {
      const first = this.#host.library.tracks[0];
      if (first && play !== false) {
        await this.play(first);
      }
    } else if (this.#audio) {
      if (this.#audio.paused && play !== false) {
        const media = this.#media(this.current);
        if (!media) {
          return;
        }
        const epoch = this.#epoch;
        if (this.#audio.source !== new URL(media.source, location.href).href) {
          await this.#audio.load(media, this.position);
        }
        if (epoch !== this.#epoch) {
          return;
        }
        await this.#audio.play();
        if (epoch === this.#epoch) {
          this.playing = !this.#audio.paused;
          this.#broadcast();
        }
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
      case "playTracks":
        this.restoreStatus = "ready";
        this.#setShared(
          startSharedQueue(
            { context: command.context ?? null, trackIds: command.trackIds },
            { index: command.index },
            { shuffle: this.shuffle, resolve: this.#resolve, startedAt: this.#startedAt() },
          ),
        );
        await this.#startCurrent();
        return;
      case "playContext":
        this.restoreStatus = "ready";
        this.#setShared(
          startSharedQueue(
            { context: command.context },
            { index: command.index, trackId: command.trackId },
            { shuffle: this.shuffle, resolve: this.#resolve, startedAt: this.#startedAt() },
          ),
        );
        await this.#startCurrent();
        return;
      case "skipToEntry": {
        const shared = skipSharedQueue(this.#shared, command.entryId);
        if (shared) {
          this.#setShared(shared);
          await this.#startCurrent();
        }
        return;
      }
      case "setRepeat":
        this.#setRepeatLocal(command.repeat);
        return;
      case "setShuffle":
        this.#setShuffleLocal(command.shuffled);
        return;
      case "enqueue":
        this.#edit({
          type: "enqueue",
          trackIds: command.trackIds,
          next: command.next,
        });
        return;
      case "removeEntries":
        await this.#removeEntriesLocal(command.entryIds);
        return;
      case "moveEntry":
        this.#edit({
          type: "move",
          entryId: command.entryId,
          to: command.to,
        });
        return;
      case "clearQueue":
        this.#edit({
          type: "clear",
        });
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

  async #activated(session: PlaybackSession, command: PlaybackCommand | null) {
    const epoch = this.#epoch;
    const state = session.state;
    this.#stopMirror();
    this.volume = this.#localVolume;
    if (state && command?.type !== "playTracks" && command?.type !== "playContext") {
      await this.#applyPlaybackState({
        ...state,
        playing: command ? false : state.playing,
        positionMs: playbackPositionMs(state, this.hub.serverNow()),
      });
    } else if (!state) {
      this.#setShared(EMPTY_SHARED_QUEUE);
      this.position = 0;
      this.playing = false;
    } else {
      this.repeat = state.repeat;
      this.shuffle = state.shuffled;
    }
    if (epoch !== this.#epoch) {
      return;
    }
    if (command) {
      await this.#runCommand(command);
    }
    if (epoch === this.#epoch) {
      this.#broadcast();
    }
  }

  #followTarget() {
    if (this.hub.connection === "connecting") {
      return;
    }
    if (this.#waitingForSession && this.hub.linked) {
      this.#waitingForSession = false;
      const pending = this.#pendingStart;
      this.#pendingStart = null;
      if (!this.#controlled && !pending) {
        void this.#restore().catch(() => {});
      }
      if (pending) {
        queueMicrotask(() => void pending());
      }
    }
    if (this.#controlled && this.hub.isPlayer) {
      this.#stopMirror();
      return;
    }
    this.#epoch++;
    this.#stopMirror();
    if (this.#controlled) {
      this.#mirror();
    } else if (this.hub.session && this.hub.linked) {
      this.playing = false;
      void this.#audio?.pause();
    }
  }

  #mirror() {
    const state = this.hub.session?.state;
    if (this.#audio && !this.#audio.paused) {
      void this.#audio.pause();
    }
    if (Date.now() >= this.#remoteVolumeLeadsUntil) {
      this.volume = this.hub.remoteDevice?.volume ?? this.#localVolume;
    }
    if (!state || !this.hub.linked) {
      this.#setShared(EMPTY_SHARED_QUEUE);
      this.position = 0;
      this.playing = false;
      this.#stopMirror();
      return;
    }
    this.#setShared(sharedQueueFromWire(state.queue, this.#resolve, this.#shared));
    this.playing = Boolean(this.hub.session?.activeConnectionId && state.playing);
    this.repeat = state.repeat;
    this.shuffle = state.shuffled;
    const tick = () => {
      const positionMs = playbackPositionMs(state, this.hub.serverNow());
      this.position = Math.min(positionMs / 1000, this.current?.duration ?? Infinity);
    };
    tick();
    this.#stopMirror();
    if (this.playing) {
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
      queue: this.#shared.wire,
      positionMs: Math.max(0, Math.round(this.position * 1000)),
      playing: this.playing,
      repeat: this.repeat,
      shuffled: this.shuffle,
    };
  }

  async #applyPlaybackState(state: PlaybackState) {
    const epoch = this.#epoch;
    this.#applyingRemotePlayback = true;
    try {
      this.#setShared(sharedQueueFromWire(state.queue, this.#resolve, this.#shared));
      this.position = state.positionMs / 1000;
      this.repeat = state.repeat;
      this.shuffle = state.shuffled;
      this.playing = state.playing;
      if (this.#audio) {
        const media = this.current ? this.#media(this.current) : undefined;
        if (!media) {
          this.playing = false;
          await this.#audio.clear();
          return;
        }
        if (this.#audio.source !== new URL(media.source, location.href).href) {
          await this.#audio.load(media, this.position);
        } else {
          await this.#audio.seek(this.position);
        }
        if (epoch !== this.#epoch) {
          return;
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

  #broadcast(started?: string) {
    if (!this.hub.isPlayer || this.#applyingRemotePlayback) {
      return;
    }
    this.#lastPositionReport = Date.now();
    this.hub.reportState(this.#playbackState(), started);
  }

  #presentationSnapshot(): PlaybackPresentationSnapshot<Track> {
    const current = this.current;
    return {
      current,
      queue: this.queue,
      currentIndex: this.currentIndex,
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

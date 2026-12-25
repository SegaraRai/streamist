import type { Track } from "@streamist/client";
import type {
  PlaybackBackend,
  PlaybackMedia,
  PlaybackOutput,
  RemotePlayback,
} from "@streamist/client/playback-backend";
import {
  currentEntry,
  type PlayEndReason,
  type PlayQueue,
  type PlayStartReason,
  type PlaybackState,
} from "@streamist/core";

import type { playbackMedia } from "#lib/playback/playback-media.ts";

import type { Cell } from "./cell.ts";
import type { PlayerEnvironment } from "./environment.ts";
import type { PlayRecorder } from "./recorder.ts";

/** How often the playing device re-anchors its position while nothing else changes. */
const POSITION_REPORT_MILLIS = 30_000;

/** Tracks that fail one after another before playback gives up rather than skipping on. */
const MAX_CONSECUTIVE_FAILURES = 3;

/** How far a track may be from its end, beyond the time since its last position, and still end. */
const ADVANCE_SLACK_SECONDS = 2;

/** Why the player leaves the current entry, or starts it over. */
export type TrackChange =
  /** It played to its end; `repeat` plays it again. */
  | "ended"
  | "repeat"
  | "next"
  | "previous"
  /** The listener chose something else to play. */
  | "selected"
  /** The listener removed it from the queue. */
  | "removed"
  | "failed";

/** How the history names a change: why the play before it ended, and why the next one began. */
const PLAY_REASONS = {
  ended: {
    end: "finished",
    start: "auto",
  },
  repeat: {
    end: "finished",
    start: "repeat",
  },
  next: {
    end: "next",
    start: "next",
  },
  previous: {
    end: "previous",
    start: "previous",
  },
  selected: {
    end: "replaced",
    start: "selected",
  },
  removed: {
    end: "replaced",
    start: "auto",
  },
  failed: {
    end: "error",
    start: "auto",
  },
} as const satisfies Record<
  TrackChange,
  {
    end: PlayEndReason;
    start: PlayStartReason;
  }
>;

export interface AudioCallbacks {
  readonly current: () => Track | null;
  readonly playQueue: () => PlayQueue;
  readonly media: (track: Track) => ReturnType<typeof playbackMedia>;
  /** What plays after the current entry unless something changes; see `reserveNext`. */
  readonly next: () => PlaybackMedia | null;
  readonly ownsAudio: () => boolean;
  readonly lastPositionReport: () => number;
  readonly broadcast: (started?: string) => void;
  readonly persist: () => Promise<void>;
  readonly syncMediaSession: () => void;
  readonly onEnded: () => void;
  /**
   * The audio went on into the next track, at the end of this one or, with "next", because the
   * system's own controls skipped. `holds` says whether it still plays that track.
   */
  readonly onAdvanced: (change: "ended" | "next", holds: () => boolean) => void;
  readonly onNextTrack: () => void;
  readonly onPreviousTrack: () => void;
  /** The system's play and pause buttons, while they are forwarded; see `forwardControls`. */
  readonly onPlayRequested: () => void;
  readonly onPauseRequested: () => void;
  /** They ask for playback to go to another device, or with null to come here. */
  readonly onTransferRequested: (deviceId: string | null) => void;
  /** They ask for the other device to stop. */
  readonly onStopRequested: () => void;
  /** The system's controls move the position or the volume of the device that plays. */
  readonly onSeekRequested: (seconds: number) => void;
  readonly onVolumeRequested: (volume: number) => void;
  readonly onSkipFailed: () => Promise<void>;
  readonly onGiveUp: () => Promise<void>;
}

/**
 * Owns this page's `PlaybackBackend`, transport state (`playing`, `position`), failure skipping,
 * and the cancellation epoch shared with session synchronization.
 */
export class PlayerAudio {
  readonly #playing: Cell<boolean>;
  readonly #position: Cell<number>;
  readonly #environment: PlayerEnvironment;
  readonly #callbacks: AudioCallbacks;
  readonly #recorder: PlayRecorder;
  #backend: PlaybackBackend | null = null;
  #failures = 0;
  #lastPersist = 0;
  /** Incremented whenever playback ownership changes or audio is cleared, canceling in-flight loads. */
  #epoch = 0;
  /** Counts the tracks loaded, to tell whether another was since. */
  #loads = 0;
  /** The clock when the position was last reported. */
  #positionAt = 0;

  constructor(environment: PlayerEnvironment, callbacks: AudioCallbacks, recorder: PlayRecorder) {
    this.#environment = environment;
    this.#callbacks = callbacks;
    this.#recorder = recorder;
    this.#playing = environment.cell(false);
    this.#position = environment.cell(0);
  }

  get playing(): boolean {
    return this.#playing.value;
  }

  set playing(value: boolean) {
    this.#playing.value = value;
  }

  /** In seconds. */
  get position(): number {
    return this.#position.value;
  }

  set position(value: number) {
    this.#position.value = value;
  }

  get backend(): PlaybackBackend | null {
    return this.#backend;
  }

  get epoch(): number {
    return this.#epoch;
  }

  get outputKind(): "browser" | "native" {
    return this.#backend?.kind ?? "browser";
  }

  /** The ID of the play under way, as the hub knows it. */
  get playId(): string | null {
    return this.#recorder.playId;
  }

  /** Invalidates any in-flight audio load or operation and pauses local playback. */
  cancel() {
    this.#epoch++;
    if (this.#backend && !this.#backend.paused) {
      void this.#backend.pause();
    }
  }

  /** Ends the play under way in the history, where the audio stands now. */
  endPlay(reason: PlayEndReason) {
    if (this.#backend) {
      this.#recorder.sample(this.#backend.positionSeconds);
    }
    this.#recorder.end(reason);
  }

  bumpEpoch() {
    this.#epoch++;
  }

  async start(initialVolume: number): Promise<void> {
    const audio = await this.#environment.openBackend();
    this.#backend = audio;
    await audio.setVolume(initialVolume);
    // While another device plays, this page mirrors that device rather than its own audio.
    audio.addEventListener("timeupdate", () => {
      if (!this.#callbacks.ownsAudio()) {
        return;
      }
      this.position = audio.positionSeconds;
      this.#positionAt = performance.now();
      this.#recorder.sample(audio.positionSeconds);
      if (audio.positionSeconds > 0) {
        this.#failures = 0;
      }
      if (Date.now() - this.#lastPersist > 5_000) {
        this.#lastPersist = Date.now();
        void this.#callbacks.persist();
      }
      if (Date.now() - this.#callbacks.lastPositionReport() > POSITION_REPORT_MILLIS) {
        this.#callbacks.broadcast();
      }
    });
    audio.addEventListener("ended", () => {
      if (this.#callbacks.ownsAudio()) {
        this.#callbacks.onEnded();
      }
    });
    audio.addEventListener("advanced", () => {
      if (!this.#callbacks.ownsAudio()) {
        return;
      }
      // The history ends the track here: from now on the position is in the next one.
      const end = trackSeconds(this.#callbacks.current());
      const elapsed = (performance.now() - this.#positionAt) / 1000;
      // Only the system's controls of the native apps skip without asking this page.
      const finished =
        audio.kind === "browser" || end - this.position <= elapsed + ADVANCE_SLACK_SECONDS;
      if (finished) {
        this.#recorder.sample(end);
      }
      const change = finished ? "ended" : "next";
      this.#recorder.end(PLAY_REASONS[change].end);
      this.#failures = 0;
      const load = this.#loads;
      this.#callbacks.onAdvanced(change, () => load === this.#loads);
    });
    audio.addEventListener("nexttrack", () => {
      this.#callbacks.onNextTrack();
    });
    audio.addEventListener("previoustrack", () => {
      this.#callbacks.onPreviousTrack();
    });
    audio.addEventListener("playrequest", () => {
      this.#callbacks.onPlayRequested();
    });
    audio.addEventListener("pauserequest", () => {
      this.#callbacks.onPauseRequested();
    });
    audio.addEventListener("transferrequest", () => {
      this.#callbacks.onTransferRequested(audio.requestedDevice);
    });
    audio.addEventListener("stoprequest", () => {
      this.#callbacks.onStopRequested();
    });
    audio.addEventListener("seekrequest", () => {
      this.#callbacks.onSeekRequested(audio.requested);
    });
    audio.addEventListener("volumerequest", () => {
      this.#callbacks.onVolumeRequested(audio.requested);
    });
    audio.addEventListener("seeked", () => {
      if (this.#callbacks.ownsAudio()) {
        this.position = audio.positionSeconds;
        this.#callbacks.broadcast();
        void this.#callbacks.persist();
      }
    });
    audio.addEventListener("play", () => {
      if (!this.#callbacks.ownsAudio()) {
        void audio.pause();
        return;
      }
      if (!audio.paused) {
        this.playing = true;
        this.#callbacks.broadcast(this.#recorder.resume(audio.positionSeconds) ?? undefined);
      }
    });
    const stopped = () => {
      if (this.#callbacks.ownsAudio() && audio.paused) {
        this.playing = false;
        void this.#callbacks.persist();
        this.#callbacks.broadcast();
      }
    };
    audio.addEventListener("pause", stopped);
    audio.addEventListener("error", () => {
      if (this.#callbacks.ownsAudio() && this.playing) {
        // A track that cannot play is skipped, just like one that fails to load.
        void this.#skipFailed();
        return;
      }
      stopped();
    });
  }

  clear() {
    this.#recorder.discard();
    this.cancel();
    if (this.#backend) {
      void this.#backend.clear();
    }
    this.playing = false;
    this.position = 0;
  }

  /** Has the backend go on into this track by itself when the current one ends. */
  reserveNext(media: PlaybackMedia | null) {
    void this.#backend?.setNext(media).catch(() => {});
  }

  /** Has the backend fetch what may play soon. */
  prefetch(media: readonly PlaybackMedia[]) {
    void this.#backend?.prefetch(media).catch(() => {});
  }

  /** Has the system's controls ask this page rather than act on its own, stopped audio. */
  offerOutputs(outputs: readonly PlaybackOutput[]) {
    void this.#backend?.offerOutputs(outputs).catch(() => {});
  }

  forwardControls(forward: boolean, remote: RemotePlayback | null) {
    void this.#backend?.forwardControls(forward, remote).catch(() => {});
  }

  /** Loads media, and what follows it, as a load forgets what was reserved. */
  async #load(backend: PlaybackBackend, media: PlaybackMedia, positionSeconds = 0) {
    this.#loads++;
    await backend.load(media, positionSeconds);
    this.reserveNext(this.#callbacks.next());
  }

  async setVolume(volume: number) {
    await this.#backend?.setVolume(volume);
  }

  /** Whether the backend has this media loaded. */
  holds(media: PlaybackMedia): boolean {
    return this.#backend?.source === this.#environment.resolveSource(media.source);
  }

  /** Takes new metadata or gain for the current track, if the backend has it loaded. */
  updateMetadata(media: PlaybackMedia) {
    if (this.#backend && this.holds(media)) {
      void this.#backend.updateMetadata(media).catch(() => {});
    }
  }

  /**
   * Whether the current track sounds already, as when a headset resumed it while the app was
   * closed.
   */
  get playsCurrent(): boolean {
    if (!this.#backend || this.#backend.paused) {
      return false;
    }
    const track = this.#callbacks.current();
    const media = track ? this.#callbacks.media(track) : undefined;
    return media !== undefined && this.holds(media);
  }

  /** Goes on with what sounds already, as this page's own. */
  async adopt() {
    if (!this.#backend) {
      return;
    }
    this.position = this.#backend.positionSeconds;
    this.playing = true;
    this.reserveNext(this.#callbacks.next());
    this.#callbacks.syncMediaSession();
    this.#callbacks.broadcast(this.#recorder.resume(this.position) ?? undefined);
    await this.#callbacks.persist();
  }

  async loadRestored(track: Track | null, position: number) {
    if (!this.#backend || !track) {
      return;
    }
    if (this.playsCurrent) {
      await this.adopt();
      return;
    }
    const media = this.#callbacks.media(track);
    if (media) {
      await this.#load(this.#backend, media, position);
    }
  }

  /** Reloads the current track at its current position after a quality change. */
  async reloadCurrent() {
    const track = this.#callbacks.current();
    if (!track || !this.#backend || !this.#callbacks.ownsAudio()) {
      return;
    }
    const wasPlaying = !this.#backend.paused;
    const position = this.#backend.positionSeconds;
    const media = this.#callbacks.media(track);
    if (!media) {
      return;
    }
    const epoch = this.#epoch;
    await this.#load(this.#backend, media, position);
    if (epoch !== this.#epoch) {
      return;
    }
    if (wasPlaying) {
      await this.#backend.play();
    }
  }

  /** Plays the current entry from its start; `change` is what made it current. */
  async startCurrent(change: TrackChange) {
    this.endPlay(PLAY_REASONS[change].end);
    const track = this.#callbacks.current();
    this.position = 0;
    const media = track ? this.#callbacks.media(track) : undefined;
    if (!track || !media || !this.#backend) {
      // A track the library lost or that has no audio yet is skipped.
      if (track || currentEntry(this.#callbacks.playQueue())) {
        await this.#skipFailed();
      } else {
        this.playing = false;
      }
      return;
    }
    const epoch = this.#epoch;
    let started: string;
    try {
      await this.#load(this.#backend, media);
      if (epoch !== this.#epoch || track.id !== this.#callbacks.current()?.id) {
        return;
      }
      // Before it plays: the backend says so on its own, which must not look like a resumption.
      started = this.#recorder.begin(PLAY_REASONS[change].start);
      await this.#backend.play();
    } catch {
      if (epoch === this.#epoch) {
        await this.#skipFailed();
      }
      return;
    }
    if (epoch !== this.#epoch || track.id !== this.#callbacks.current()?.id) {
      return;
    }
    this.playing = !this.#backend.paused;
    this.#callbacks.syncMediaSession();
    this.#callbacks.broadcast(started);
    await this.#callbacks.persist();
  }

  /** Takes note that the backend already plays the current entry, having gone on into it. */
  async continueCurrent(change: TrackChange) {
    const track = this.#callbacks.current();
    const media = track ? this.#callbacks.media(track) : undefined;
    if (!media || !this.#backend || !this.holds(media)) {
      await this.startCurrent(change);
      return;
    }
    this.reserveNext(this.#callbacks.next());
    this.position = this.#backend.positionSeconds;
    this.playing = !this.#backend.paused;
    const started = this.#recorder.begin(PLAY_REASONS[change].start);
    this.#callbacks.syncMediaSession();
    this.#callbacks.broadcast(started);
    await this.#callbacks.persist();
  }

  /** Waits paused at the start of the current entry, ready to play. */
  async stopAtCurrent(change: TrackChange) {
    this.endPlay(PLAY_REASONS[change].end);
    this.playing = false;
    this.position = 0;
    const track = this.#callbacks.current();
    const media = track ? this.#callbacks.media(track) : undefined;
    if (this.#backend) {
      const epoch = this.#epoch;
      await this.#backend.pause();
      if (epoch !== this.#epoch) {
        return;
      }
      if (media) {
        await this.#load(this.#backend, media, 0).catch(() => {});
      }
    }
    this.#callbacks.syncMediaSession();
    await this.#callbacks.persist();
    this.#callbacks.broadcast();
  }

  async toggle(play?: boolean) {
    const track = this.#callbacks.current();
    if (!track || !this.#backend) {
      return;
    }
    if (this.#backend.paused && play !== false) {
      const media = this.#callbacks.media(track);
      if (!media) {
        return;
      }
      const epoch = this.#epoch;
      if (!this.holds(media)) {
        await this.#load(this.#backend, media, this.position);
      }
      if (epoch !== this.#epoch) {
        return;
      }
      await this.#backend.play();
      if (epoch === this.#epoch) {
        this.playing = !this.#backend.paused;
        this.#callbacks.broadcast();
      }
    } else if (!this.#backend.paused && play !== true) {
      await this.#backend.pause();
    }
  }

  seek(value: number) {
    if (this.#backend) {
      this.#recorder.sample(this.#backend.positionSeconds);
    }
    this.#recorder.jump(value);
    if (this.#backend) {
      void this.#backend.seek(value);
    }
    this.position = value;
    this.#callbacks.broadcast();
  }

  /** Loads and aligns local audio to a state received when taking over playback. */
  async applyState(state: PlaybackState) {
    const epoch = this.#epoch;
    this.position = state.positionMs / 1000;
    this.playing = state.playing;
    if (this.#backend) {
      const track = this.#callbacks.current();
      const media = track ? this.#callbacks.media(track) : undefined;
      if (!media) {
        this.playing = false;
        await this.#backend.clear();
        return;
      }
      if (!this.holds(media)) {
        await this.#load(this.#backend, media, this.position);
      } else {
        await this.#backend.seek(this.position);
      }
      if (epoch !== this.#epoch) {
        return;
      }
      if (state.playing) {
        // A browser may refuse to start without a user gesture: other devices should see this
        // one paused rather than assuming it resumed.
        await this.#backend.play().catch(() => {
          this.playing = false;
        });
      } else {
        await this.#backend.pause();
      }
    }
    this.#callbacks.syncMediaSession();
  }

  /** Moves past a track that cannot play, until several in a row have failed. */
  async #skipFailed() {
    if (this.#environment.silent) {
      // The track waits paused, as a real one would play.
      this.playing = false;
      this.#callbacks.syncMediaSession();
      this.#callbacks.broadcast();
      return;
    }
    this.#failures++;
    if (
      this.#failures >= MAX_CONSECUTIVE_FAILURES ||
      this.#callbacks.playQueue().entries.length <= 1
    ) {
      this.#failures = 0;
      await this.#callbacks.onGiveUp();
      return;
    }
    await this.#callbacks.onSkipFailed();
  }
}

function trackSeconds(track: Track | null): number {
  return track ? (track.durationMs ?? track.duration * 1000) / 1000 : 0;
}

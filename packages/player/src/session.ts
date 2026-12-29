import type { Track } from "@streamist/client/library";
import {
  playbackPositionMs,
  type ContextResolver,
  type PlaybackCommand,
  type PlaybackSession,
  type PlaybackState,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

import type { PlayerAudio } from "./audio.ts";
import type { Cell } from "./cell.ts";
import type { PlayerDevice } from "./device.ts";
import type { PlayerEnvironment } from "./environment.ts";
import { PlaybackHub } from "./hub.ts";
import type { PlayerQueue } from "./queue.ts";
import { keepsOwnPlayback } from "./rejoin.ts";

export interface SessionCallbacks {
  readonly userId: () => string | null;
  readonly onLibraryChanged: (revision: number | null) => void;
  readonly onJobsChanged: () => void;
  readonly onTrackChanged: () => void;
  readonly execute: (command: PlaybackCommand) => Promise<void>;
  readonly restore: () => Promise<void>;
}

/**
 * Coordinates this page with the account's playback hub: connection lifecycle, serialized command
 * execution, mirroring another playing device, and broadcasting state when this page plays.
 */
export class PlayerSession {
  readonly hub: PlaybackHub;

  readonly #environment: PlayerEnvironment;
  readonly #queue: PlayerQueue;
  readonly #device: PlayerDevice;
  readonly #audio: PlayerAudio;
  readonly #callbacks: SessionCallbacks;

  /**
   * Pending ownership claim sent to the hub: `"adopted"` for audio already playing before the page
   * opened, `"kept"` for local playback continued while disconnected.
   */
  readonly #claim: Cell<"adopted" | "kept" | null>;
  /** Whether the hub was connected on the previous `#followTarget()` pass. */
  #joined = false;
  /** True if local playback changed while disconnected from the hub. */
  #ahead = false;
  #applyingRemotePlayback = false;
  #mirrorTimer: ReturnType<typeof setInterval> | null = null;
  #lastPositionReport = 0;
  #operations = Promise.resolve();
  /** User actions queued while waiting for the initial hub session. */
  #pending: (() => Promise<void>)[] = [];
  #waitingForSession = true;

  constructor(
    environment: PlayerEnvironment,
    queue: PlayerQueue,
    device: PlayerDevice,
    audio: PlayerAudio,
    callbacks: SessionCallbacks,
  ) {
    this.#environment = environment;
    this.#queue = queue;
    this.#device = device;
    this.#audio = audio;
    this.#callbacks = callbacks;
    this.#claim = environment.cell<"adopted" | "kept" | null>(null);

    this.hub = new PlaybackHub(
      {
        device: () => ({
          deviceId: this.hub.deviceId as DeviceId,
          name: this.#device.deviceName,
          kind: this.#environment.deviceKind,
          canPlay: true,
          volume: this.#device.localVolume,
        }),
        onDevicesChanged: () => {
          if (this.hub.remoteDevice) {
            this.#device.syncRemoteVolume(this.hub.remoteDevice.volume);
          }
        },
        onChange: () => {
          this.#followTarget();
        },
        onActivate: (session, command) => {
          void this.schedule(() => this.#activated(session, command));
        },
        onDeactivate: () => {
          this.#audio.endPlay("transfer");
          this.#audio.cancel();
        },
        onCommand: (command) => {
          void this.schedule(() => this.#callbacks.execute(command), command.type === "setVolume");
        },
        onLibrary: (revision) => {
          this.#callbacks.onLibraryChanged(revision);
        },
        onJobs: () => {
          this.#callbacks.onJobsChanged();
        },
      },
      environment.cell,
    );
  }

  get controlled(): boolean {
    return this.hub.connection === "connected";
  }

  get ownsAudio(): boolean {
    return !this.controlled || this.hub.isPlayer || this.#claim.value !== null;
  }

  get waitingForSession(): boolean {
    return this.#waitingForSession;
  }

  get lastPositionReport(): number {
    return this.#lastPositionReport;
  }

  beginStart(online: boolean) {
    this.#waitingForSession = online;
  }

  /**
   * Defers an action until the hub reports whether another device is already active. Starting to
   * play replaces what waits; an action with `follow` comes after it.
   */
  whenReady(action: () => Promise<void>, follow = false): boolean {
    if (!this.#waitingForSession || !this.#environment.isOnline()) {
      return false;
    }
    this.#pending = follow ? [...this.#pending, action] : [action];
    return true;
  }

  /** Runs local playback operations one at a time, dropping stale work after an ownership change. */
  schedule(operation: () => Promise<void>, deviceOnly = false): Promise<void> {
    const epoch = this.#audio.epoch;
    this.#operations = this.#operations
      .then(async () => {
        if (epoch !== this.#audio.epoch || (!deviceOnly && !this.ownsAudio)) {
          return;
        }
        await operation();
      })
      .catch(() => {
        if (epoch !== this.#audio.epoch) {
          return;
        }
        this.#audio.playing = false;
        this.broadcast();
        this.#environment.failed("unplayable");
      });
    return this.#operations;
  }

  /** Joins the account's playback hub. */
  async connect(resolve: ContextResolver): Promise<void> {
    const userId = this.#callbacks.userId();
    if (!userId) {
      return;
    }
    await this.hub.connect(this.#environment.deviceId(userId), (handlers) =>
      this.#environment.openLink(userId, handlers, resolve),
    );
  }

  clear() {
    this.#stopMirror();
    this.#pending = [];
    this.hub.disconnect();
  }

  /** Sends a command to whichever device currently owns playback. */
  remote(command: PlaybackCommand) {
    if (
      this.whenReady(() => {
        this.remote(command);
        return Promise.resolve();
      }, true)
    ) {
      return;
    }
    if (!this.hub.linked) {
      return;
    }
    void this.hub.command(command).then((error) => {
      if (error === "offline") {
        this.#environment.failed("unreachable");
      } else if (error) {
        this.#environment.failed("inactive");
      }
    });
  }

  broadcast(started?: string) {
    if (this.#applyingRemotePlayback) {
      return;
    }
    if (!this.hub.isPlayer) {
      this.#ahead ||= !this.controlled;
      return;
    }
    this.#lastPositionReport = Date.now();
    this.hub.reportState(this.#playbackState(), started);
  }

  async #activated(session: PlaybackSession, command: PlaybackCommand | null) {
    const epoch = this.#audio.epoch;
    const state = session.state;
    this.#stopMirror();
    this.#device.activateLocal();
    const claim = this.#claim.value;
    this.#claim.value = null;
    if (claim === "kept") {
      // The hub's state is the one from before the connection was lost.
      if (command) {
        await this.#callbacks.execute(command);
      }
      if (epoch === this.#audio.epoch) {
        this.broadcast(this.#audio.playId ?? undefined);
      }
      return;
    }
    if (claim === "adopted" && this.#audio.playsCurrent) {
      await this.#audio.adopt();
      return;
    }
    if (state && command?.type !== "playTracks" && command?.type !== "playContext") {
      await this.#applyPlaybackState({
        ...state,
        playing: command ? false : state.playing,
        positionMs: playbackPositionMs(state, this.hub.serverNow()),
      });
    } else if (!state) {
      this.#queue.clear();
      this.#callbacks.onTrackChanged();
      this.#audio.position = 0;
      this.#audio.playing = false;
    } else {
      this.#queue.repeat = state.repeat;
      this.#queue.shuffle = state.shuffled;
    }
    if (epoch !== this.#audio.epoch) {
      return;
    }
    if (command) {
      await this.#callbacks.execute(command);
    }
    if (epoch === this.#audio.epoch) {
      this.broadcast();
    }
  }

  #followTarget() {
    if (this.hub.connection === "connecting") {
      return;
    }
    const joined = this.#joined;
    this.#joined = this.controlled;
    const first = this.#waitingForSession && this.hub.linked;
    if (first) {
      this.#waitingForSession = false;
      const pending = this.#pending;
      this.#pending = [];
      const run = async () => {
        for (const action of pending) {
          await action();
        }
      };
      if (this.controlled) {
        queueMicrotask(() => void run());
      } else {
        // Offline: restore the last local queue before running queued actions.
        void this.#callbacks
          .restore()
          .catch(() => {})
          .then(run);
      }
    }
    if (!this.controlled && !joined && !first && this.hub.linked) {
      // Failed reconnect attempt while already offline; leave local playback untouched.
      return;
    }
    this.#stopMirror();
    if (this.controlled && this.hub.isPlayer) {
      return;
    }
    if (this.controlled) {
      // Re-evaluate pending claims if another session update arrived before the hub answered.
      const adopts = first || this.#claim.value === "adopted";
      const returned = !joined || this.#claim.value === "kept";
      if (adopts ? this.#adopt() : returned && this.#keep()) {
        return;
      }
      this.#claim.value = null;
      this.#mirror();
    } else if (joined && this.hub.linked) {
      this.#lost();
    } else {
      this.#audio.bumpEpoch();
    }
  }

  /** Handles hub disconnect: local playback continues offline, while mirrored playback stops. */
  #lost() {
    const player = this.#claim.value !== null || this.hub.wasPlayer;
    this.#claim.value = null;
    this.#ahead = player && this.#audio.playing;
    if (!player) {
      this.#audio.playing = false;
      this.#audio.cancel();
    }
  }

  /**
   * Claims hub ownership to preserve offline playback when `keepsOwnPlayback` allows it.
   * The hub confirms by sending `activate`.
   */
  #keep(): boolean {
    const { session, deviceId } = this.hub;
    if (!session || !deviceId || !this.#queue.current) {
      return false;
    }
    const kept = keepsOwnPlayback(
      {
        deviceId,
        playing: this.#audio.playing,
        ahead: this.#ahead,
        wasPlayer: this.hub.wasPlayer,
      },
      session,
    );
    if (kept) {
      this.#claim.value = "kept";
      this.hub.claim();
    }
    return kept;
  }

  /**
   * Claims hub ownership when no device is active and the session's current track is already
   * playing locally. The hub either activates this connection or sends the winning device's session.
   */
  #adopt(): boolean {
    const { session } = this.hub;
    if (!session?.state || session.activeDeviceId) {
      return false;
    }
    if (this.#queue.prepareWire(session.state.queue)) {
      return false;
    }
    this.#queue.applyWire(session.state.queue);
    this.#queue.repeat = session.state.repeat;
    this.#queue.shuffle = session.state.shuffled;
    if (!this.#audio.playsCurrent) {
      return false;
    }
    this.#claim.value = "adopted";
    this.#callbacks.onTrackChanged();
    this.hub.claim();
    return true;
  }

  #mirror() {
    const state = this.hub.session?.state;
    this.#audio.endPlay("transfer");
    this.#audio.cancel();
    this.#device.syncRemoteVolume(this.hub.remoteDevice?.volume, true);
    if (!state || !this.hub.linked) {
      this.#queue.clear();
      this.#callbacks.onTrackChanged();
      this.#audio.position = 0;
      this.#audio.playing = false;
      this.#stopMirror();
      return;
    }
    const preparing = this.#queue.prepareWire(state.queue);
    if (preparing) {
      this.#stopMirror();
      preparing.then(
        () => {
          if (this.hub.session?.state === state && this.controlled && !this.hub.isPlayer) {
            this.#mirror();
          }
        },
        // Retry on the next state update from the hub.
        () => {},
      );
      return;
    }
    this.#queue.applyWire(state.queue);
    void this.#queue.prepareCurrent();
    this.#callbacks.onTrackChanged();
    this.#audio.playing = Boolean(this.hub.session?.activeConnectionId && state.playing);
    this.#queue.repeat = state.repeat;
    this.#queue.shuffle = state.shuffled;
    const tick = () => {
      const positionMs = playbackPositionMs(state, this.hub.serverNow());
      const current: Track | null = this.#queue.current;
      this.#audio.position = Math.min(positionMs / 1000, current?.duration ?? Infinity);
    };
    tick();
    this.#stopMirror();
    if (this.#audio.playing) {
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
      queue: this.#queue.wire,
      positionMs: Math.max(0, Math.round(this.#audio.position * 1000)),
      playing: this.#audio.playing,
      repeat: this.#queue.repeat,
      shuffled: this.#queue.shuffle,
    };
  }

  async #applyPlaybackState(state: PlaybackState) {
    this.#applyingRemotePlayback = true;
    try {
      const epoch = this.#audio.epoch;
      let failure: { error: unknown } | null = null;
      try {
        await this.#queue.prepareWire(state.queue);
      } catch (error) {
        failure = {
          error,
        };
      }
      if (epoch !== this.#audio.epoch) {
        return;
      }
      // Apply the wire queue even without its tracks so subsequent state reports preserve the account's queue.
      this.#queue.applyWire(state.queue);
      this.#callbacks.onTrackChanged();
      this.#queue.repeat = state.repeat;
      this.#queue.shuffle = state.shuffled;
      await this.#audio.applyState(
        failure
          ? {
              ...state,
              playing: false,
            }
          : state,
      );
      if (failure) {
        throw failure.error;
      }
    } finally {
      this.#applyingRemotePlayback = false;
    }
  }
}

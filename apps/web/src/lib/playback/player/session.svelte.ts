import { msg } from "@lingui/core/macro";
import type { Track } from "@streamist/client";
import {
  playbackPositionMs,
  type ContextResolver,
  type DeviceId,
  type PlaybackCommand,
  type PlaybackSession,
  type PlaybackState,
  type TrackId,
} from "@streamist/core";

import { createFixturePlaybackLink } from "#fixtures/playback";
import { deviceId as storedDeviceId } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { playbackDeviceKind } from "#lib/playback/device.ts";
import { PlaybackConnect } from "#lib/playback/playback-connect.ts";
import { PlaybackHub } from "#lib/playback/playback-hub.svelte.ts";
import { platform } from "#platform/client";

import type { PlayerAudio } from "./audio.svelte.ts";
import type { PlayerDevice } from "./device.svelte.ts";
import type { PlayerQueue } from "./queue.svelte.ts";

export interface SessionCallbacks {
  readonly client: () => ClientContext;
  readonly userId: () => string | null;
  readonly library: () => LibraryState;
  readonly setError: (error: UiMessage) => void;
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

  readonly #queue: PlayerQueue;
  readonly #device: PlayerDevice;
  readonly #audio: PlayerAudio;
  readonly #callbacks: SessionCallbacks;

  #applyingRemotePlayback = false;
  /** Whether this page asks the hub to be the player of what sounds here already. */
  #adopting = $state(false);
  #mirrorTimer: ReturnType<typeof setInterval> | null = null;
  #lastPositionReport = 0;
  #operations = Promise.resolve();
  /** What the user did before the hub answered, in order. */
  #pending: (() => Promise<void>)[] = [];
  #waitingForSession = true;

  constructor(
    queue: PlayerQueue,
    device: PlayerDevice,
    audio: PlayerAudio,
    callbacks: SessionCallbacks,
  ) {
    this.#queue = queue;
    this.#device = device;
    this.#audio = audio;
    this.#callbacks = callbacks;

    this.hub = new PlaybackHub({
      device: () => ({
        deviceId: this.hub.deviceId as DeviceId,
        name: this.#device.deviceName,
        kind: playbackDeviceKind(platform, navigator.userAgent),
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
    });
  }

  get controlled(): boolean {
    return this.hub.connection === "connected";
  }

  get ownsAudio(): boolean {
    return !this.controlled || this.hub.isPlayer || this.#adopting;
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
    if (!this.#waitingForSession || !navigator.onLine) {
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
        this.#callbacks.setError(msg`This track could not be played.`);
      });
    return this.#operations;
  }

  /** Joins the account's playback hub. */
  async connect(resolve: ContextResolver): Promise<void> {
    const userId = this.#callbacks.userId();
    if (!userId) {
      return;
    }
    const client = this.#callbacks.client();
    const library = this.#callbacks.library();
    const deviceId = storedDeviceId(client, userId) as DeviceId;
    writePageCookie(pageCookies.device, deviceId, client.href("/"));
    await this.hub.connect(deviceId, (handlers) => {
      const fixtureLink = createFixturePlaybackLink(
        handlers,
        library.tracks.map(({ id }) => id as TrackId),
        resolve,
      );
      return Promise.resolve(fixtureLink ?? new PlaybackConnect(client, handlers));
    });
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
        this.#callbacks.setError(msg`The playing device could not be reached.`);
      } else if (error) {
        this.#callbacks.setError(msg`No device is playing.`);
      }
    });
  }

  broadcast(started?: string) {
    if (!this.hub.isPlayer || this.#applyingRemotePlayback) {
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
    const adopting = this.#adopting;
    this.#adopting = false;
    if (adopting && this.#audio.playsCurrent) {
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
        // Without a hub, the actions work on the queue this device had last.
        void this.#callbacks
          .restore()
          .catch(() => {})
          .then(run);
      }
    }
    if (this.controlled && this.hub.isPlayer) {
      this.#stopMirror();
      return;
    }
    this.#stopMirror();
    if (this.controlled) {
      if (first && this.#adopt()) {
        return;
      }
      this.#adopting = false;
      this.#mirror();
    } else if (this.hub.session && this.hub.linked) {
      this.#audio.playing = false;
      this.#audio.cancel();
    } else {
      this.#audio.bumpEpoch();
    }
  }

  /**
   * Takes playback for this device if no other has it and the account's current track sounds here
   * already. The hub answers by activating this page, or tells of the device that was faster.
   */
  #adopt(): boolean {
    const { session, deviceId } = this.hub;
    if (!session?.state || session.activeDeviceId || !deviceId) {
      return false;
    }
    this.#queue.applyWire(session.state.queue);
    this.#queue.repeat = session.state.repeat;
    this.#queue.shuffle = session.state.shuffled;
    if (!this.#audio.playsCurrent) {
      return false;
    }
    this.#adopting = true;
    this.#callbacks.onTrackChanged();
    this.hub.transfer(deviceId);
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
    this.#queue.applyWire(state.queue);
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
      this.#queue.applyWire(state.queue);
      this.#callbacks.onTrackChanged();
      this.#queue.repeat = state.repeat;
      this.#queue.shuffle = state.shuffled;
      await this.#audio.applyState(state);
    } finally {
      this.#applyingRemotePlayback = false;
    }
  }
}

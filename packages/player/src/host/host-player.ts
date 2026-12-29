import { type PlaybackSession, type PlaybackState, EMPTY_SESSION } from "@streamist/core/playback";

import { PlayerCore } from "../player-core.ts";
import { HOST_CONNECTION_ID, type ViewMessage } from "./protocol.ts";

/** Max age (ms) of a polled native player position before re-anchoring. */
const READ_MILLIS = 500;

/** Max time (ms) to wait for play history upload when the app is closing. */
const CLOSING_MILLIS = 3_000;

/** Max position drift (ms) tolerated before pushing an updated view to pages. */
const DRIFT_MILLIS = 500;

/** Host-side `PlayerCore` that owns native playback and publishes view snapshots to pages. */
export class HostPlayer extends PlayerCore {
  /** Last observed position and timestamp (polled at 2 Hz). */
  #position = {
    seconds: 0,
    playing: false,
    at: 0,
  };
  /** Snapshot most recently published to webview pages, used for deduplication. */
  #told: {
    state: string;
    queue: PlaybackState["queue"] | null;
    positionMs: number;
    at: number;
  } | null = null;
  #shownMedia: {
    trackId: string;
    media: string;
  } | null = null;

  /** Syncs backend followers and updates system control metadata when the current track changes. */
  override follow(): void {
    super.follow();
    const { current } = this;
    const media = current && this.parts.session.ownsAudio ? this.media(current) : undefined;
    if (!current || !media) {
      this.#shownMedia = null;
      return;
    }
    const shown = this.#shownMedia;
    const value = JSON.stringify(media);
    if (shown?.media === value) {
      return;
    }
    this.#shownMedia = {
      trackId: current.id,
      media: value,
    };
    if (shown?.trackId === current.id) {
      this.parts.audio.updateMetadata(media);
    }
  }

  /** Reads what plays now and next again. Resolves once it is there, also where it could not be read. */
  async renew(): Promise<void> {
    await this.parts.queue.fetchNearest();
  }

  /** Sets this device's volume regardless of which device is currently active. */
  setOwnVolume(volume: number): void {
    const { deviceId } = this.hub;
    if (deviceId) {
      this.setDeviceVolume(deviceId, volume);
    }
  }

  /**
   * Shuts down playback for this scope, pausing first so the hub sees a paused state before
   * disconnect. When `closing` is true, keeps the track loaded for headset resume and bounds
   * history upload time before app exit.
   */
  async leave(closing = false): Promise<void> {
    const { audio, session } = this.parts;
    const { backend } = audio;
    if (backend && session.ownsAudio && !backend.paused) {
      await backend.pause().catch(() => {});
    }
    // Unsent history remains persisted and will be uploaded the next time this account opens.
    const sent = this.finishHistory();
    if (closing) {
      await Promise.race([
        sent,
        new Promise((resolve) => {
          setTimeout(resolve, CLOSING_MILLIS);
        }),
      ]);
    }
    session.clear();
    await backend?.dispose();
    if (!closing) {
      await backend?.clear().catch(() => {});
    }
  }

  /** Builds the next `ViewMessage` for pages, or null if unchanged (unless `again` is true). */
  view(again: boolean): ViewMessage | null {
    const { session } = this.parts;
    const { hub } = this;
    if (again) {
      this.#told = null;
    }
    const now = Date.now();
    if (session.waitingForSession) {
      // Session state is not known yet; omit `session` so the page keeps its existing display.
      return this.#tell(
        {
          type: "view",
          connection: hub.accountConnection,
          devices: [],
        },
        null,
        now,
      );
    }
    const shown = session.ownsAudio
      ? this.#ownSession(now)
      : onThisClock(hub.session ?? EMPTY_SESSION, hub.serverNow() - now);
    return this.#tell(
      {
        type: "view",
        connection: hub.accountConnection,
        devices: hub.devices,
      },
      shown,
      now,
    );
  }

  #tell(view: ViewMessage, session: PlaybackSession | null, now: number): ViewMessage | null {
    const told = this.#told;
    const state = session?.state ?? null;
    const { positionMs = 0, anchorAt = now, queue = null, ...rest } = state ?? {};
    const position = positionMs + (state?.playing ? now - anchorAt : 0);
    const key = JSON.stringify([view, session && { ...session, state: state && rest }]);
    if (told?.state === key && told.queue === queue) {
      const expected = told.positionMs + (state?.playing ? now - told.at : 0);
      if (Math.abs(expected - position) <= DRIFT_MILLIS) {
        return null;
      }
    }
    this.#told = {
      state: key,
      queue,
      positionMs: position,
      at: now,
    };
    return session
      ? {
          ...view,
          session: {
            ...session,
            state: state && {
              ...state,
              queue: told?.queue === queue ? null : queue,
            },
          },
        }
      : view;
  }

  /** Builds a local `PlaybackSession` with this host as active player, online or offline. */
  #ownSession(now: number): PlaybackSession {
    const { audio, queue } = this.parts;
    const { playing, position } = this;
    if (this.#position.seconds !== position || this.#position.playing !== playing) {
      this.#position = {
        seconds: position,
        playing,
        at: now,
      };
    }
    return {
      ...EMPTY_SESSION,
      history: this.hub.session?.history ?? [],
      activeDeviceId: this.hub.deviceId,
      activeConnectionId: HOST_CONNECTION_ID,
      state: queue.playQueue.entries.length
        ? {
            queue: queue.wire,
            positionMs: Math.max(0, Math.round(audio.position * 1000)),
            // Clamp anchor age so stalled playback does not advance past the last reported position.
            anchorAt: Math.max(this.#position.at, now - READ_MILLIS),
            playing,
            repeat: this.repeat,
            shuffled: this.shuffle,
          }
        : null,
    };
  }
}

/** Converts a hub session's timestamps to the local clock by subtracting `offset`. */
function onThisClock(session: PlaybackSession, offset: number): PlaybackSession {
  return {
    ...session,
    ...(session.pausedAt === undefined ? {} : { pausedAt: session.pausedAt - offset }),
    state: session.state && {
      ...session.state,
      anchorAt: session.state.anchorAt - offset,
    },
  };
}

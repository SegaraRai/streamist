import type { PlaybackSession, PlaybackState } from "@streamist/core";
import { EMPTY_SESSION } from "@streamist/core";

import { PlayerCore } from "#lib/playback/player/player-core.svelte.ts";

import { HOST_CONNECTION_ID, type ViewMessage } from "../protocol.ts";

/** How long the native player's position stands before it is read again. */
const READ_MILLIS = 500;

/** How long a closed app may take to send the history. */
const CLOSING_MILLIS = 3_000;

/** How far a page's idea of the position may be off before it is told again. */
const DRIFT_MILLIS = 500;

/** The account's playback as the app's host plays or mirrors it. */
export class HostPlayer extends PlayerCore {
  /** The position as it was last read, and when: it is read twice a second. */
  #position = {
    seconds: 0,
    playing: false,
    at: 0,
  };
  /** What the pages were last told. */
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

  /** Has the backend follow what changed, and keeps what the system's controls show current. */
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

  /** Sets the volume of this device, whichever plays. */
  setOwnVolume(volume: number): void {
    const { deviceId } = this.hub;
    if (deviceId) {
      this.setDeviceVolume(deviceId, volume);
    }
  }

  /**
   * Stops playing here for good: the hub hears that it is paused before it loses this device.
   * `closing` leaves the track to a headset, and gives the history a moment to be sent, as the
   * system may halt a closed app at once.
   */
  async leave(closing = false): Promise<void> {
    const { audio, session } = this.parts;
    const { backend } = audio;
    if (backend && session.ownsAudio && !backend.paused) {
      await backend.pause().catch(() => {});
    }
    // What cannot be sent now is kept, and goes the next time this account is open.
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

  /** What to tell the pages, or null if they know; `again` tells them in any case. */
  view(again: boolean): ViewMessage | null {
    const { session } = this.parts;
    const { hub } = this;
    if (again) {
      this.#told = null;
    }
    const now = Date.now();
    if (session.waitingForSession) {
      // Nobody knows yet what plays; the page goes on showing what it came with.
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

  /** The session with this device as its player, whether or not the hub knows. */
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
            // Music that stalls does not go on with the clock.
            anchorAt: Math.max(this.#position.at, now - READ_MILLIS),
            playing,
            repeat: this.repeat,
            shuffled: this.shuffle,
          }
        : null,
    };
  }
}

/** The hub's session with its times on the clock of this device, which is behind by `offset`. */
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

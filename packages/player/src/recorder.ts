import type { Play, PlayEndReason, PlayStartReason } from "@streamist/core/playback";
import { createUuidV7 } from "@streamist/core/primitives";

/** How often a play under way is saved, so that a crash loses no more than this. */
const SAVE_MILLIS = 5_000;

/** How far the position may run ahead of the clock and still have been listened to. */
const SLACK_MILLIS = 1_500;

/** Playback taken up this close to the start of a track is a play of its own. */
const FRESH_MILLIS = 1_000;

/** What the player says about the entry it plays. */
export type PlaySubject = Omit<
  Play,
  | "id"
  | "playId"
  | "startedAt"
  | "utcOffsetMinutes"
  | "endedAt"
  | "listenedMs"
  | "endPositionMs"
  | "startReason"
  | "endReason"
>;

export interface PlayRecorderCallbacks {
  /** The current entry, or null when nothing of it can be recorded, as while signed out. */
  readonly subject: () => PlaySubject | null;
  /** The latest play the account's devices know of. */
  readonly latest: () => { id: string; trackId: string } | null;
  /** Keeps the play for this page until the returned function is called. */
  readonly hold: (id: string) => () => void;
  readonly save: (play: Play, open: boolean) => Promise<void>;
  /** A play is ready to be sent. */
  readonly onSaved: () => void;
}

interface OpenPlay {
  play: Play;
  /** The position and the clock when it was last looked at. */
  positionMs: number;
  at: number;
  savedAt: number;
  release: () => void;
}

/**
 * Records what this page plays. One record covers the time from when a track starts here until it
 * ends or another device takes over. How long it sounded adds up from the position, which stands
 * still while paused or loading; a jump further than the clock went is a seek, not listening.
 */
export class PlayRecorder {
  readonly #callbacks: PlayRecorderCallbacks;
  #open: OpenPlay | null = null;
  /** The play that last ended here for good, which nothing continues. */
  #ended: string | null = null;
  #writes = Promise.resolve();

  constructor(callbacks: PlayRecorderCallbacks) {
    this.#callbacks = callbacks;
  }

  /** The ID of the play under way, as the hub knows it. */
  get playId(): string | null {
    return this.#open?.play.playId ?? null;
  }

  /** Begins a play of the current entry from its start, and names it. */
  begin(reason: PlayStartReason): string {
    return this.#begin(reason, createUuidV7(), 0);
  }

  /**
   * Playback goes on from `positionSeconds`. When this page was not playing the track already, it
   * takes up the play of another device, or of this one before a reload. Answers the ID of a
   * play that is new to the account, or null.
   */
  resume(positionSeconds: number): string | null {
    const positionMs = positionSeconds * 1000;
    const subject = this.#callbacks.subject();
    if (this.#open && this.#open.play.trackId === subject?.trackId) {
      this.#mark(this.#open, positionMs);
      return null;
    }
    this.end("replaced");
    const latest = this.#callbacks.latest();
    if (
      latest &&
      latest.trackId === subject?.trackId &&
      latest.id !== this.#ended &&
      positionMs >= FRESH_MILLIS
    ) {
      this.#begin("resumed", latest.id, positionMs);
      return null;
    }
    const fresh = positionMs < FRESH_MILLIS;
    return this.#begin(fresh ? "selected" : "resumed", createUuidV7(), positionMs);
  }

  /** The position moved, by playing or by a jump. */
  sample(positionSeconds: number): void {
    const open = this.#open;
    if (!open) {
      return;
    }
    const positionMs = positionSeconds * 1000;
    const moved = positionMs - open.positionMs;
    const elapsed = performance.now() - open.at;
    if (moved > 0 && moved <= elapsed + SLACK_MILLIS) {
      open.play.listenedMs += moved;
    }
    this.#mark(open, positionMs);
    if (open.play.listenedMs > 0 && open.at - open.savedAt >= SAVE_MILLIS) {
      open.savedAt = open.at;
      this.#save(open, true);
    }
  }

  /** The listener jumped to a position: what lies between was not heard. */
  jump(positionSeconds: number): void {
    if (this.#open) {
      this.#mark(this.#open, positionSeconds * 1000);
    }
  }

  /** Ends the play, if there is one. A track that never sounded leaves no record. */
  end(reason: PlayEndReason): void {
    const open = this.#open;
    if (!open) {
      return;
    }
    this.#open = null;
    if (reason !== "transfer" && reason !== "interrupted") {
      this.#ended = open.play.playId;
    }
    if (open.play.listenedMs <= 0) {
      open.release();
      return;
    }
    open.play.endReason = reason;
    this.#save(open, false);
    void this.#writes.then(() => {
      open.release();
      this.#callbacks.onSaved();
    });
  }

  /** Forgets the play under way, as when the user signed out and nothing may be saved. */
  discard(): void {
    this.#open?.release();
    this.#open = null;
  }

  /** Resolves once everything recorded so far is saved. */
  settled(): Promise<void> {
    return this.#writes;
  }

  #begin(reason: PlayStartReason, playId: string, positionMs: number): string {
    this.end("replaced");
    const subject = this.#callbacks.subject();
    if (!subject) {
      return playId;
    }
    const now = Date.now();
    const id = createUuidV7(now);
    const at = performance.now();
    this.#open = {
      play: {
        ...subject,
        id,
        playId,
        startedAt: now,
        utcOffsetMinutes: -new Date(now).getTimezoneOffset(),
        endedAt: now,
        listenedMs: 0,
        endPositionMs: Math.round(positionMs),
        startReason: reason,
        // What it stays if the page goes away.
        endReason: "interrupted",
      },
      positionMs,
      at,
      savedAt: at,
      release: this.#callbacks.hold(id),
    };
    return playId;
  }

  #mark(open: OpenPlay, positionMs: number): void {
    open.positionMs = positionMs;
    open.at = performance.now();
    open.play.endPositionMs = Math.max(0, Math.round(positionMs));
    open.play.endedAt = Math.max(open.play.startedAt, Date.now());
  }

  #save({ play }: OpenPlay, open: boolean): void {
    const saved: Play = { ...play, listenedMs: Math.round(play.listenedMs) };
    this.#writes = this.#writes
      .then(() => this.#callbacks.save(saved, open))
      .catch((error: unknown) => {
        console.warn("A play could not be saved", error);
      });
  }
}

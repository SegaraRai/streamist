import type { Play, PlayEndReason, PlayStartReason } from "@streamist/core/playback";
import { createUuidV7 } from "@streamist/core/primitives";

/** Checkpoint interval (ms) for persisting an in-progress play against crashes. */
const SAVE_MILLIS = 5_000;

/** Max tolerance (ms) for position advancing faster than wall-clock time before treating as a seek. */
const SLACK_MILLIS = 1_500;

/** Position threshold (ms) below which resuming is treated as starting a new play. */
const FRESH_MILLIS = 1_000;

/** Track and playback context metadata provided by the player for a play record. */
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
  /** Returns current track metadata, or null when recording is disabled (e.g. signed out). */
  readonly subject: () => PlaySubject | null;
  /** Most recent play entry known to the hub session. */
  readonly latest: () => { id: string; trackId: string } | null;
  /** Acquires a hold on `id` until the returned release callback is invoked. */
  readonly hold: (id: string) => () => void;
  readonly save: (play: Play, open: boolean) => Promise<void>;
  /** Called after a finalized play has been persisted and is ready to upload. */
  readonly onSaved: () => void;
}

interface OpenPlay {
  play: Play;
  /** Last sampled playback position (ms) and `performance.now()` timestamp. */
  positionMs: number;
  at: number;
  savedAt: number;
  release: () => void;
}

/**
 * Tracks play history for local playback. Each record spans from track start until completion or
 * handoff to another device. Listened time accumulates from position deltas bounded by elapsed
 * wall-clock time so pauses, buffering, and seeks are excluded.
 */
export class PlayRecorder {
  readonly #callbacks: PlayRecorderCallbacks;
  #open: OpenPlay | null = null;
  /** Play ID most recently finalized locally so it is not erroneously resumed. */
  #ended: string | null = null;
  #writes = Promise.resolve();

  constructor(callbacks: PlayRecorderCallbacks) {
    this.#callbacks = callbacks;
  }

  /** Active play ID reported to the hub, or null if no play is in progress. */
  get playId(): string | null {
    return this.#open?.play.playId ?? null;
  }

  /** Starts a new play record for the current track from position 0 and returns its play ID. */
  begin(reason: PlayStartReason): string {
    return this.#begin(reason, createUuidV7(), 0);
  }

  /**
   * Resumes recording at `positionSeconds`. Continues an existing local or transferred play when
   * applicable; otherwise starts a new play and returns its play ID (or null if continuing).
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

  /** Samples the current playback position, accumulating listened time when advancing normally. */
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

  /** Records an explicit seek to `positionSeconds` without counting the skipped interval. */
  jump(positionSeconds: number): void {
    if (this.#open) {
      this.#mark(this.#open, positionSeconds * 1000);
    }
  }

  /** Finalizes the active play record, or drops it if no audio was listened to. */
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

  /** Discards the active play record without persisting (e.g. on sign-out). */
  discard(): void {
    this.#open?.release();
    this.#open = null;
  }

  /** Resolves once all queued play-record writes have completed. */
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
        // Default end reason if the page closes before `end()` is called.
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

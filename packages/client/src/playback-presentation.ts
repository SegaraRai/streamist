import type { CreditRole, Lyrics } from "@streamist/core";

import type { ArtworkSource } from "./library.ts";

export type PlaybackPresentationMode = "compact" | "desktop-panel" | "expanded";

export type PlaybackPresentationTransition =
  | { type: "show"; mode: PlaybackPresentationMode }
  | { type: "toggle"; mode: Exclude<PlaybackPresentationMode, "compact"> }
  | { type: "collapse" };

export interface PlaybackSourceContext {
  kind: "library" | "album" | "artist" | "playlist" | "search" | "radio" | "unknown";
  id?: string;
  title?: string;
}

export type PlaybackArtwork = ArtworkSource;

export interface PlaybackCredit {
  artistId: string;
  artistName: string;
  creditedAs?: string | null | undefined;
  role: CreditRole;
  roleLabel?: string | null | undefined;
}

export interface PlaybackOutputDevice {
  id: string;
  label: string;
  kind: "browser" | "native" | "remote";
}

/** One entry of the queue: the same track may be queued more than once. */
export interface PlaybackQueueItem<TTrack> {
  entryId: number;
  track: TTrack;
  /** Queued by the user rather than part of the context. */
  user: boolean;
  /** Where the entry stands in the player's whole queue, for moving it. */
  index: number;
}

export interface PlaybackPresentationSnapshot<TTrack> {
  current: TTrack | null;
  queue: readonly PlaybackQueueItem<TTrack>[];
  /** The index of the current entry in `queue`, or -1. */
  currentIndex: number;
  sourceContext: PlaybackSourceContext | null;
  artwork: PlaybackArtwork | null;
  positionSeconds: number;
  durationSeconds: number;
  playing: boolean;
  volume: number;
  lyrics: Lyrics | null;
  credits: readonly PlaybackCredit[];
  offline: boolean;
  outputDevice: PlaybackOutputDevice;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
  mode: PlaybackPresentationMode;
}

export interface PlaybackPresentationActions<TTrack> {
  play(track: TTrack, context?: readonly TTrack[]): Promise<void>;
  toggle(): Promise<void>;
  playNext(): Promise<void>;
  playPrevious(): Promise<void>;
  seek(positionSeconds: number): void;
  setVolume(volume: number): void;
  toggleShuffle(): void;
  cycleRepeat(): void;
  moveInQueue(entryId: number, to: number): void;
  removeFromQueue(entryId: number): void;
  playNextAfterCurrent(track: TTrack): void;
  transition(transition: PlaybackPresentationTransition): void;
}

export interface PlaybackPresentationAdapter<TTrack> {
  snapshot(): PlaybackPresentationSnapshot<TTrack>;
  actions: PlaybackPresentationActions<TTrack>;
}

export function transitionPlaybackPresentation(
  current: PlaybackPresentationMode,
  transition: PlaybackPresentationTransition,
): PlaybackPresentationMode {
  if (transition.type === "collapse") {
    return "compact";
  }
  if (transition.type === "show") {
    return transition.mode;
  }
  return current === transition.mode ? "compact" : transition.mode;
}

/**
 * A read-through facade over the application's single playback session.
 * Renderers share this contract while platform playback remains behind the adapter.
 */
export class PlaybackPresentationModel<TTrack> {
  readonly #adapter: PlaybackPresentationAdapter<TTrack>;

  constructor(adapter: PlaybackPresentationAdapter<TTrack>) {
    this.#adapter = adapter;
  }

  get snapshot(): PlaybackPresentationSnapshot<TTrack> {
    return this.#adapter.snapshot();
  }

  get current(): TTrack | null {
    return this.snapshot.current;
  }

  get queue(): readonly PlaybackQueueItem<TTrack>[] {
    return this.snapshot.queue;
  }

  get sourceContext(): PlaybackSourceContext | null {
    return this.snapshot.sourceContext;
  }

  get artwork(): PlaybackArtwork | null {
    return this.snapshot.artwork;
  }

  get positionSeconds(): number {
    return this.snapshot.positionSeconds;
  }

  get durationSeconds(): number {
    return this.snapshot.durationSeconds;
  }

  get playing(): boolean {
    return this.snapshot.playing;
  }

  get volume(): number {
    return this.snapshot.volume;
  }

  get lyrics(): Lyrics | null {
    return this.snapshot.lyrics;
  }

  get credits(): readonly PlaybackCredit[] {
    return this.snapshot.credits;
  }

  get offline(): boolean {
    return this.snapshot.offline;
  }

  get outputDevice(): PlaybackOutputDevice {
    return this.snapshot.outputDevice;
  }

  get shuffle(): boolean {
    return this.snapshot.shuffle;
  }

  get repeat(): "off" | "all" | "one" {
    return this.snapshot.repeat;
  }

  get mode(): PlaybackPresentationMode {
    return this.snapshot.mode;
  }

  play(track: TTrack, context?: readonly TTrack[]): Promise<void> {
    return this.#adapter.actions.play(track, context);
  }

  toggle(): Promise<void> {
    return this.#adapter.actions.toggle();
  }

  playNext(): Promise<void> {
    return this.#adapter.actions.playNext();
  }

  playPrevious(): Promise<void> {
    return this.#adapter.actions.playPrevious();
  }

  seek(positionSeconds: number): void {
    this.#adapter.actions.seek(positionSeconds);
  }

  setVolume(volume: number): void {
    this.#adapter.actions.setVolume(volume);
  }

  toggleShuffle(): void {
    this.#adapter.actions.toggleShuffle();
  }

  cycleRepeat(): void {
    this.#adapter.actions.cycleRepeat();
  }

  moveInQueue(entryId: number, to: number): void {
    this.#adapter.actions.moveInQueue(entryId, to);
  }

  removeFromQueue(entryId: number): void {
    this.#adapter.actions.removeFromQueue(entryId);
  }

  playNextAfterCurrent(track: TTrack): void {
    this.#adapter.actions.playNextAfterCurrent(track);
  }

  transition(transition: PlaybackPresentationTransition): void {
    this.#adapter.actions.transition(transition);
  }
}

export function createPlaybackPresentationModel<TTrack>(
  adapter: PlaybackPresentationAdapter<TTrack>,
): PlaybackPresentationModel<TTrack> {
  return new PlaybackPresentationModel(adapter);
}

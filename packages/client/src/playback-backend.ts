export type PlaybackEventName =
  | "timeupdate"
  | "ended"
  /** Playback went on into the track given to `setNext`, which is the loaded one now. */
  | "advanced"
  | "play"
  | "pause"
  /** The media could not be played; playback stopped. */
  | "error"
  | "nexttrack"
  | "previoustrack";

export interface PlaybackMedia {
  source: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  mediaType?: string;
  byteSize?: number;
  durationSeconds: number;
  /** What the volume is multiplied by while this plays, at most 1; evens out loudness. */
  gain?: number;
  locale?: string;
}

export interface PlaybackSnapshot {
  source: string | null;
  /** Names the loaded media, as each `load` or `setNext` did; the same source may repeat. */
  item: string | null;
  positionSeconds: number;
  durationSeconds: number;
  volume: number;
  playing: boolean;
}

export interface PlaybackBackend {
  readonly kind: "browser" | "native";
  readonly source: string | null;
  readonly positionSeconds: number;
  readonly paused: boolean;
  load(media: PlaybackMedia, positionSeconds?: number): Promise<void>;
  /**
   * Has media follow the loaded one without a gap, or nothing. Ask again after every `load` and
   * "advanced", which use up what was reserved. Where it cannot follow, "ended" comes instead.
   */
  setNext(media: PlaybackMedia | null): Promise<void>;
  /** Takes new metadata or gain for the loaded media, without loading it again. */
  updateMetadata(media: PlaybackMedia): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionSeconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  clear(): Promise<void>;
  addEventListener(name: PlaybackEventName, listener: () => void): void;
  dispose(): Promise<void>;
}

type ListenerMap = Map<PlaybackEventName, Set<() => void>>;

export abstract class EventPlaybackBackend implements PlaybackBackend {
  protected readonly listeners: ListenerMap = new Map();

  abstract readonly kind: "browser" | "native";
  abstract readonly source: string | null;
  abstract readonly positionSeconds: number;
  abstract readonly paused: boolean;

  abstract load(media: PlaybackMedia, positionSeconds?: number): Promise<void>;
  abstract setNext(media: PlaybackMedia | null): Promise<void>;
  abstract updateMetadata(media: PlaybackMedia): Promise<void>;
  abstract play(): Promise<void>;
  abstract pause(): Promise<void>;
  abstract seek(positionSeconds: number): Promise<void>;
  abstract setVolume(volume: number): Promise<void>;
  abstract clear(): Promise<void>;
  abstract dispose(): Promise<void>;

  addEventListener(name: PlaybackEventName, listener: () => void): void {
    const listeners = this.listeners.get(name) ?? new Set();
    listeners.add(listener);
    this.listeners.set(name, listeners);
  }

  protected emit(name: PlaybackEventName): void {
    for (const listener of this.listeners.get(name) ?? []) {
      listener();
    }
  }
}

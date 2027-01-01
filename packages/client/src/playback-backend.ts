export type PlaybackEventName =
  | "timeupdate"
  | "ended"
  /** Playback advanced gaplessly into the track registered with `setNext`. */
  | "advanced"
  | "play"
  | "pause"
  /** Playback failed and stopped. */
  | "error"
  /** System media controls changed the playback position of the loaded media. */
  | "seeked"
  /** System media control requests emitted when forwarding is enabled; see `forwardControls`. */
  | "nexttrack"
  | "previoustrack"
  | "playrequest"
  | "pauserequest"
  /** Request to transfer playback to another device or back to this device; see `requestedDevice`. */
  | "transferrequest"
  /** Request to stop remote playback and return control locally in a paused state. */
  | "stoprequest"
  /** Numeric control requests (seek position or volume); see `requested`. */
  | "seekrequest"
  | "volumerequest";

export interface PlaybackMedia {
  source: string;
  title: string;
  artist: string;
  album: string;
  /** Lets the system's media controls open the album's page (Android). */
  albumId?: string | undefined;
  artwork?: string | undefined;
  mediaType?: string | undefined;
  byteSize?: number | undefined;
  durationSeconds: number;
  /** Linear gain multiplier (<= 1) applied for loudness normalization. */
  gain?: number;
  locale?: string | undefined;
}

/** State of playback on another device, exposed to local system media controls. */
export interface RemotePlayback {
  /** Queue entry identifier for this playback instance. */
  readonly item: string;
  readonly media: PlaybackMedia;
  /** Playback position (ms) at `anchorAt` on the local clock; advances while `playing` is true. */
  readonly positionMs: number;
  readonly anchorAt: number;
  readonly playing: boolean;
  /** Remote device ID, display name, and device kind. */
  readonly deviceId: string;
  readonly device: string;
  readonly kind: string;
  readonly volume: number | null;
}

/** Remote playback device exposed as a selectable output in system controls. */
export interface PlaybackOutput {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly volume: number | null;
}

export interface PlaybackSnapshot {
  source: string | null;
  /** Unique item ID assigned by `load` or `setNext` (distinguishes repeated sources). */
  item: string | null;
  positionSeconds: number;
  durationSeconds: number;
  volume: number;
  /** Whether playback is active or buffering to play. */
  playing: boolean;
  /** Monotonic snapshot counter used to discard out-of-order updates. */
  sequence: number;
}

export interface PlaybackBackend {
  readonly kind: "browser" | "native";
  readonly source: string | null;
  readonly positionSeconds: number;
  readonly paused: boolean;
  load(media: PlaybackMedia, positionSeconds?: number): Promise<void>;
  /**
   * Queues media to follow the current track gaplessly (or clears it with null). Must be called
   * again after each `load` or `"advanced"` event; falls back to `"ended"` if gapless fails.
   */
  setNext(media: PlaybackMedia | null): Promise<void>;
  /**
   * Prefetches upcoming media in order when bandwidth is idle, replacing any previous list.
   * No-op on backends without local caching.
   */
  prefetch(media: readonly PlaybackMedia[]): Promise<void>;
  /** Updates metadata or loudness gain for the currently loaded media without reloading it. */
  updateMetadata(media: PlaybackMedia): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionSeconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  /**
   * Controls whether system play/pause buttons emit `"playrequest"`/`"pauserequest"` for remote
   * forwarding instead of acting locally. Backends that support remote metadata display `remote`.
   */
  forwardControls(forward: boolean, remote: RemotePlayback | null): Promise<void>;
  /** Seek position (seconds) or volume from the most recent numeric control request. */
  readonly requested: number;
  /** Publishes available remote playback devices to system output pickers. */
  offerOutputs(outputs: readonly PlaybackOutput[]): Promise<void>;
  /** Target device ID from the most recent transfer request, or null for this device. */
  readonly requestedDevice: string | null;
  clear(): Promise<void>;
  addEventListener(name: PlaybackEventName, listener: () => void): void;
  dispose(): Promise<void>;
}

type ListenerMap = Map<PlaybackEventName, Set<() => void>>;

export abstract class EventPlaybackBackend implements PlaybackBackend {
  protected readonly listeners: ListenerMap = new Map();
  requested = 0;
  requestedDevice: string | null = null;

  abstract readonly kind: "browser" | "native";
  abstract readonly source: string | null;
  abstract readonly positionSeconds: number;
  abstract readonly paused: boolean;

  abstract load(media: PlaybackMedia, positionSeconds?: number): Promise<void>;
  abstract setNext(media: PlaybackMedia | null): Promise<void>;
  abstract prefetch(media: readonly PlaybackMedia[]): Promise<void>;
  abstract updateMetadata(media: PlaybackMedia): Promise<void>;
  abstract play(): Promise<void>;
  abstract pause(): Promise<void>;
  abstract seek(positionSeconds: number): Promise<void>;
  abstract setVolume(volume: number): Promise<void>;
  abstract forwardControls(forward: boolean, remote: RemotePlayback | null): Promise<void>;
  abstract clear(): Promise<void>;
  abstract dispose(): Promise<void>;

  async offerOutputs(_outputs: readonly PlaybackOutput[]): Promise<void> {}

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

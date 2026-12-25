export type PlaybackEventName =
  | "timeupdate"
  | "ended"
  /** Playback went on into the track given to `setNext`, which is the loaded one now. */
  | "advanced"
  | "play"
  | "pause"
  /** The media could not be played; playback stopped. */
  | "error"
  /** The system's controls moved the position of the loaded media. */
  | "seeked"
  /** The system's controls ask for these; see `PlaybackBackend.forwardControls`. */
  | "nexttrack"
  | "previoustrack"
  | "playrequest"
  | "pauserequest"
  /** To play on another device, or here again; see `PlaybackBackend.requestedDevice`. */
  | "transferrequest"
  /** To stop playing on another device: playback comes here, paused. */
  | "stoprequest"
  /** These come with a number; see `PlaybackBackend.requested`. */
  | "seekrequest"
  | "volumerequest";

export interface PlaybackMedia {
  source: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string | undefined;
  mediaType?: string | undefined;
  byteSize?: number | undefined;
  durationSeconds: number;
  /** What the volume is multiplied by while this plays, at most 1; evens out loudness. */
  gain?: number;
  locale?: string | undefined;
}

/** What another device plays, for the system's controls of this one to show. */
export interface RemotePlayback {
  /** Names this turn of the track in the queue. */
  readonly item: string;
  readonly media: PlaybackMedia;
  /** Where it stood at `anchorAt` on this device's clock; from there it goes on while it plays. */
  readonly positionMs: number;
  readonly anchorAt: number;
  readonly playing: boolean;
  /** That device, its name, and what it is. */
  readonly deviceId: string;
  readonly device: string;
  readonly kind: string;
  readonly volume: number | null;
}

/** Another device that the system may offer to play on. */
export interface PlaybackOutput {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly volume: number | null;
}

export interface PlaybackSnapshot {
  source: string | null;
  /** Names the loaded media, as each `load` or `setNext` did; the same source may repeat. */
  item: string | null;
  positionSeconds: number;
  durationSeconds: number;
  volume: number;
  /** Whether it plays, or will once enough has arrived. */
  playing: boolean;
  /** Counts the snapshots: a lower one is older, however late it arrives. */
  sequence: number;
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
  /**
   * Fetches what may play soon, in order, while what plays does not need the connection. It
   * replaces what was asked for before; a backend that keeps no files does nothing.
   */
  prefetch(media: readonly PlaybackMedia[]): Promise<void>;
  /** Takes new metadata or gain for the loaded media, without loading it again. */
  updateMetadata(media: PlaybackMedia): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionSeconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  /**
   * Whether the system's play and pause buttons only ask the page, with "playrequest" and
   * "pauserequest", because another device plays. Otherwise they act on the loaded media at once.
   * A backend whose controls can show what plays there shows `remote`.
   */
  forwardControls(forward: boolean, remote: RemotePlayback | null): Promise<void>;
  /** The position in seconds, or the volume, that the last request asked for. */
  readonly requested: number;
  /** Tells which devices there are beside this one, where the system lists outputs of music. */
  offerOutputs(outputs: readonly PlaybackOutput[]): Promise<void>;
  /** The device that the last request asked to play on; null is this one. */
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

import { DEFAULT_VOLUME } from "@streamist/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { ClientScope } from "./api-transport.ts";

export type PlaybackEventName =
  | "timeupdate"
  | "ended"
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
  locale?: string;
}

export interface PlaybackSnapshot {
  source: string | null;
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
  /** Shows new metadata for the loaded media, such as changed artwork, without loading it again. */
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

abstract class EventPlaybackBackend implements PlaybackBackend {
  protected readonly listeners: ListenerMap = new Map();

  abstract readonly kind: "browser" | "native";
  abstract readonly source: string | null;
  abstract readonly positionSeconds: number;
  abstract readonly paused: boolean;

  abstract load(media: PlaybackMedia, positionSeconds?: number): Promise<void>;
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

export class HtmlPlaybackBackend extends EventPlaybackBackend {
  readonly kind = "browser" as const;

  readonly #audio = new Audio();

  constructor() {
    super();

    this.#audio.preload = "metadata";
    for (const event of ["timeupdate", "ended", "play", "pause", "error"] as const) {
      this.#audio.addEventListener(event, () => this.emit(event));
    }
  }

  get source(): string | null {
    return this.#audio.currentSrc || null;
  }

  get positionSeconds(): number {
    return this.#audio.currentTime;
  }

  get paused(): boolean {
    return this.#audio.paused;
  }

  async load(media: PlaybackMedia, positionSeconds = 0): Promise<void> {
    this.#audio.src = media.source;
    this.#audio.currentTime = positionSeconds;
  }

  // A page shows its metadata through the Media Session, which the player updates itself.
  async updateMetadata(_media: PlaybackMedia): Promise<void> {}

  async play(): Promise<void> {
    await this.#audio.play();
  }

  async pause(): Promise<void> {
    this.#audio.pause();
  }

  async seek(positionSeconds: number): Promise<void> {
    this.#audio.currentTime = positionSeconds;
  }

  async setVolume(volume: number): Promise<void> {
    this.#audio.volume = volume;
  }

  async clear(): Promise<void> {
    this.#audio.pause();
    this.#audio.removeAttribute("src");
    this.#audio.load();
  }

  async dispose(): Promise<void> {
    await this.clear();
    this.listeners.clear();
  }
}

export class TauriPlaybackBackend extends EventPlaybackBackend {
  readonly kind = "native" as const;

  readonly #scope: ClientScope;

  constructor(scope: ClientScope) {
    super();

    this.#scope = scope;
  }

  #snapshot: PlaybackSnapshot = {
    source: null,
    positionSeconds: 0,
    durationSeconds: 0,
    volume: DEFAULT_VOLUME,
    playing: false,
  };
  #unlisten: UnlistenFn[] = [];
  #pollTimer: ReturnType<typeof setInterval> | null = null;

  async initialise(): Promise<void> {
    this.#unlisten = await Promise.all([
      listen<PlaybackSnapshot>("playback://state", ({ payload }) => {
        this.#acceptSnapshot(payload);
      }),
      listen("playback://error", () => {
        this.#snapshot = {
          ...this.#snapshot,
          playing: false,
        };
        this.emit("error");
      }),
      listen("playback://next", () => this.emit("nexttrack")),
      listen("playback://previous", () => this.emit("previoustrack")),
    ]);
    this.#snapshot = await invoke<PlaybackSnapshot>("playback_state");
    this.#pollTimer = setInterval(() => {
      void invoke<PlaybackSnapshot>("playback_state").then((snapshot) =>
        this.#acceptSnapshot(snapshot),
      );
    }, 500);
  }

  get source(): string | null {
    return this.#snapshot.source;
  }

  get positionSeconds(): number {
    return this.#snapshot.positionSeconds;
  }

  get paused(): boolean {
    return !this.#snapshot.playing;
  }

  async load(media: PlaybackMedia, positionSeconds = 0): Promise<void> {
    // The host keeps playing for the account that loaded the media, whatever page controls it.
    this.#acceptSnapshot(
      await invoke<PlaybackSnapshot>("playback_load", {
        account: this.#scope.account,
        profile: this.#scope.profile ?? "owner",
        media,
        positionSeconds,
      }),
    );
  }

  async updateMetadata(media: PlaybackMedia): Promise<void> {
    this.#acceptSnapshot(await invoke<PlaybackSnapshot>("playback_update_metadata", { media }));
  }

  async play(): Promise<void> {
    this.#acceptSnapshot(await invoke<PlaybackSnapshot>("playback_play"));
  }

  async pause(): Promise<void> {
    this.#acceptSnapshot(await invoke<PlaybackSnapshot>("playback_pause"));
  }

  async seek(positionSeconds: number): Promise<void> {
    this.#acceptSnapshot(await invoke<PlaybackSnapshot>("playback_seek", { positionSeconds }));
  }

  async setVolume(volume: number): Promise<void> {
    this.#acceptSnapshot(await invoke<PlaybackSnapshot>("playback_set_volume", { volume }));
  }

  async clear(): Promise<void> {
    this.#acceptSnapshot(await invoke<PlaybackSnapshot>("playback_clear"));
  }

  async dispose(): Promise<void> {
    for (const unlisten of this.#unlisten) {
      unlisten();
    }
    this.#unlisten = [];
    if (this.#pollTimer) {
      clearInterval(this.#pollTimer);
    }
    this.#pollTimer = null;
    this.listeners.clear();
  }

  #acceptSnapshot(snapshot: PlaybackSnapshot): void {
    const previous = this.#snapshot;
    this.#snapshot = snapshot;
    if (previous.playing !== snapshot.playing) {
      this.emit(snapshot.playing ? "play" : "pause");
    }
    if (previous.positionSeconds !== snapshot.positionSeconds) {
      this.emit("timeupdate");
    }
    if (
      snapshot.durationSeconds > 0 &&
      snapshot.positionSeconds >= snapshot.durationSeconds &&
      previous.positionSeconds < snapshot.durationSeconds
    ) {
      this.emit("ended");
    }
  }
}

export async function createPlaybackBackend(scope: ClientScope): Promise<PlaybackBackend> {
  if (!isTauri()) {
    return new HtmlPlaybackBackend();
  }
  const backend = new TauriPlaybackBackend(scope);
  await backend.initialise();
  return backend;
}

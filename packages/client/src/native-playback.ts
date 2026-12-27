import { DEFAULT_VOLUME } from "@streamist/core/playback";

import type { ClientScope } from "./api-transport.ts";
import {
  EventPlaybackBackend,
  type PlaybackMedia,
  type PlaybackOutput,
  type PlaybackSnapshot,
  type RemotePlayback,
} from "./playback-backend.ts";

/** Number of extra position polls after playback pauses, to catch natural track end. */
const STILL_POLLS = 4;

/** Bridge interface to the native host's playback commands and events. */
export interface NativePlayerHost {
  invoke<Result>(command: string, args?: Record<string, unknown>): Promise<Result>;
  /** Subscribes `handler` to a host event and returns an unsubscribe function. */
  listen(event: string, handler: (payload: never) => void): Promise<() => void>;
}

export class NativePlaybackBackend extends EventPlaybackBackend {
  readonly kind = "native" as const;

  readonly #scope: Pick<ClientScope, "account" | "profile">;
  readonly #host: NativePlayerHost;

  constructor(scope: Pick<ClientScope, "account" | "profile">, host: NativePlayerHost) {
    super();

    this.#scope = scope;
    this.#host = host;
  }

  #snapshot: PlaybackSnapshot = {
    source: null,
    item: null,
    positionSeconds: 0,
    durationSeconds: 0,
    volume: DEFAULT_VOLUME,
    playing: false,
    sequence: 0,
  };
  /** Queued next track keyed by the item ID registered with the native host. */
  #next: {
    item: string;
    media: PlaybackMedia;
  } | null = null;
  #unlisten: (() => void)[] = [];
  #pollTimer: ReturnType<typeof setInterval> | null = null;

  async initialise(): Promise<void> {
    this.#unlisten = await Promise.all([
      this.#host.listen("playback://state", (payload: PlaybackSnapshot) => {
        this.#acceptSnapshot(payload);
      }),
      this.#host.listen("playback://error", () => {
        this.#snapshot = {
          ...this.#snapshot,
          playing: false,
        };
        this.emit("error");
      }),
      this.#host.listen("playback://next-failed", () => {
        // Preload failed; clear the queued next track so normal load handles errors on advance.
        this.#next = null;
        if (atEnd(this.#snapshot)) {
          this.emit("ended");
        }
      }),
      this.#host.listen("playback://seeked", (payload: PlaybackSnapshot) => {
        this.#acceptSnapshot(payload);
        this.emit("seeked");
      }),
      this.#host.listen("playback://next", () => {
        this.emit("nexttrack");
      }),
      this.#host.listen("playback://previous", () => {
        this.emit("previoustrack");
      }),
      this.#host.listen("playback://play", () => {
        this.emit("playrequest");
      }),
      this.#host.listen("playback://pause", () => {
        this.emit("pauserequest");
      }),
      this.#host.listen("playback://transfer", (device: string | null) => {
        this.requestedDevice = device;
        this.#sent = device !== null;
        this.emit("transferrequest");
      }),
      this.#host.listen("playback://stop", () => {
        this.emit("stoprequest");
      }),
      this.#host.listen("playback://seek", (seconds: number) => {
        this.requested = seconds;
        this.emit("seekrequest");
      }),
      this.#host.listen("playback://volume", (volume: number) => {
        this.requested = volume;
        this.emit("volumerequest");
      }),
    ]);
    // Reset control forwarding in case a previous page left it enabled.
    await this.forwardControls(false, null);
    // Clear any next track queued by a previous page.
    this.#snapshot = await this.#host.invoke<PlaybackSnapshot>("playback_set_next", {
      next: null,
    });
    // Poll position while playing and briefly after pausing; the host pushes resume events.
    let still = 0;
    this.#pollTimer = setInterval(() => {
      still = this.#snapshot.playing ? 0 : still + 1;
      if (still > STILL_POLLS) {
        return;
      }
      void this.#host
        .invoke<PlaybackSnapshot>("playback_state")
        .then((snapshot) => this.#acceptSnapshot(snapshot));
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
    const item = crypto.randomUUID();
    this.#next = null;
    // Ignore host snapshots for earlier items once this load starts.
    this.#snapshot = {
      ...this.#snapshot,
      item,
    };
    this.#acceptSnapshot(
      await this.#host.invoke<PlaybackSnapshot>("playback_load", {
        ...this.#owner,
        media: {
          ...media,
          item,
        },
        positionSeconds,
      }),
    );
  }

  async setNext(media: PlaybackMedia | null): Promise<void> {
    if (!media && !this.#next) {
      return;
    }
    if (media && this.#next?.media.source === media.source) {
      if (JSON.stringify(this.#next.media) === JSON.stringify(media)) {
        return;
      }
      this.#next.media = media;
      await this.#update(this.#next.item, media);
      return;
    }
    const next = media && {
      item: crypto.randomUUID(),
      media,
    };
    this.#next = next;
    try {
      this.#acceptSnapshot(
        await this.#host.invoke<PlaybackSnapshot>("playback_set_next", {
          next: next && {
            ...this.#owner,
            media: {
              ...next.media,
              item: next.item,
            },
          },
        }),
      );
    } catch {
      // It is loaded when its turn comes, where a failure is handled.
      if (this.#next === next) {
        this.#next = null;
      }
    }
  }

  async prefetch(media: readonly PlaybackMedia[]): Promise<void> {
    await this.#host.invoke("playback_prefetch", {
      ...this.#owner,
      // Skip entries without a known byteSize so oversized files are not cached unboundedly.
      media: media.flatMap(({ source, byteSize }) => (byteSize ? [{ source, byteSize }] : [])),
    });
  }

  async updateMetadata(media: PlaybackMedia): Promise<void> {
    const { item } = this.#snapshot;
    if (item) {
      await this.#update(item, media);
    }
  }

  async #update(item: string, media: PlaybackMedia): Promise<void> {
    this.#acceptSnapshot(
      await this.#host.invoke<PlaybackSnapshot>("playback_update_metadata", {
        ...this.#owner,
        media: {
          ...media,
          item,
        },
      }),
    );
  }

  /** Account and profile that own the loaded media in the native host. */
  get #owner() {
    return {
      account: this.#scope.account,
      profile: this.#scope.profile ?? "owner",
    };
  }

  async play(): Promise<void> {
    this.#acceptSnapshot(await this.#host.invoke<PlaybackSnapshot>("playback_play"));
  }

  async pause(): Promise<void> {
    this.#acceptSnapshot(await this.#host.invoke<PlaybackSnapshot>("playback_pause"));
  }

  async seek(positionSeconds: number): Promise<void> {
    this.#acceptSnapshot(
      await this.#host.invoke<PlaybackSnapshot>("playback_seek", {
        positionSeconds,
      }),
    );
  }

  async setVolume(volume: number): Promise<void> {
    this.#acceptSnapshot(
      await this.#host.invoke<PlaybackSnapshot>("playback_set_volume", {
        volume,
      }),
    );
  }

  /** Whether the active remote device has played since becoming the remote target. */
  #heard = false;
  /** Whether the user explicitly transferred playback via system controls (show even if paused). */
  #sent = false;

  async forwardControls(forward: boolean, remote: RemotePlayback | null): Promise<void> {
    // Do not surface a stale paused remote device in system controls unless it played or was targeted.
    this.#heard = remote !== null && (this.#heard || this.#sent || remote.playing);
    this.#sent &&= remote === null;
    await this.#host.invoke("playback_forward_controls", {
      forward,
      remote:
        remote && this.#heard
          ? {
              ...this.#owner,
              ...remote,
              media: {
                ...remote.media,
                item: remote.item,
              },
            }
          : null,
    });
  }

  override async offerOutputs(outputs: readonly PlaybackOutput[]): Promise<void> {
    await this.#host.invoke("playback_offer_outputs", {
      outputs,
    });
  }

  async clear(): Promise<void> {
    this.#next = null;
    this.#snapshot = {
      ...this.#snapshot,
      item: null,
    };
    this.#acceptSnapshot(await this.#host.invoke<PlaybackSnapshot>("playback_clear"));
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
    if (snapshot.sequence < previous.sequence) {
      return;
    }
    const advanced = snapshot.item !== null && snapshot.item === this.#next?.item;
    if (previous.item && snapshot.item !== previous.item && !advanced) {
      return;
    }
    this.#snapshot = snapshot;
    if (advanced) {
      this.#next = null;
      this.emit("advanced");
    }
    if (previous.playing !== snapshot.playing) {
      this.emit(snapshot.playing ? "play" : "pause");
    }
    if (previous.positionSeconds !== snapshot.positionSeconds) {
      this.emit("timeupdate");
    }
    // When a next track is queued, the native host advances automatically instead of ending.
    if (!advanced && !this.#next && atEnd(snapshot) && !atEnd(previous)) {
      this.emit("ended");
    }
  }
}

function atEnd({ positionSeconds, durationSeconds }: PlaybackSnapshot): boolean {
  return durationSeconds > 0 && positionSeconds >= durationSeconds;
}

/**
 * Synchronous and asynchronous bridge exposed by the native app host to the embedded player script.
 * All methods except `invoke` return synchronously; structured payloads are serialized as JSON.
 */
export interface HostBridge {
  /** Invokes a native playback command. */
  invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
  /** Broadcasts a message to open webview pages; returns true if at least one page received it. */
  publish(message: string): boolean;

  /** Returns whether playback should continue after the user closes the app window. */
  playsWhenClosed(): boolean;

  /** Returns compact local library metadata as serialized `LibraryLines`, or null if unavailable. */
  libraryLines(account: string, profile: string): string | null;
  /** Returns serialized public entities for a track along with its album, artists, and tags. */
  trackEntities(account: string, profile: string, id: string): string;
  /** Returns the local file URL for a downloaded track, or null if not cached. */
  savedTrack(account: string, profile: string, id: string): string | null;

  /** Returns the local library revision, or null if no library is cached. */
  libraryRevision(account: string, profile: string): number | null;

  /** Returns the serialized `OpenMessage` from the last active page while signed in, or null. */
  loadOpening(): string | null;
  saveOpening(account: string, profile: string, opening: string): void;
  forgetOpening(): void;

  loadPlayer(account: string, profile: string): string | null;
  savePlayer(account: string, profile: string, player: string): void;

  savePlay(account: string, profile: string, id: string, play: string, open: boolean): void;
  /** Returns serialized completed play records awaiting upload, oldest first. */
  waitingPlays(account: string, profile: string, limit: number): string;
  removePlays(account: string, profile: string, ids: readonly string[]): void;
}

/** Network connectivity state; `type` follows browser Network Information API values (see `prefetchCount`). */
export interface ConnectionInfo {
  readonly online: boolean;
  readonly type: string;
}

/** Events pushed from the native host into `HostSession`. */
export type HostEvent =
  | {
      readonly from: "page";
      readonly message: import("./protocol.ts").PageMessage;
    }
  /** Native player event such as `playback://state`. */
  | {
      readonly from: "player";
      readonly event: string;
      readonly payload: unknown;
    }
  /** Local cached library for the given scope was updated. */
  | {
      readonly from: "library";
      readonly account: string;
      readonly profile: string;
    }
  | {
      readonly from: "network";
      readonly network: ConnectionInfo;
    }
  /** Headless resume trigger when no page opens the player (e.g. headset resume). */
  | {
      readonly from: "resume";
    }
  /** App window closed by the user. */
  | {
      readonly from: "closed";
    };

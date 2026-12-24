/**
 * What the app's host does for its player, as functions it gives the script. All but `invoke`
 * answer at once; larger values cross as JSON.
 */
export interface HostBridge {
  /** Runs a command of the native player. */
  invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
  /** Tells the pages, and answers whether there is one. */
  publish(message: string): boolean;

  /** Whether music plays on after the user closed the app. */
  playsWhenClosed(): boolean;

  /** The tracks of the library kept on this device, as `LibraryLines`; null without one. */
  libraryLines(account: string, profile: string): string | null;
  /** A track with the album, the artists and the tags it names, as public entities. */
  trackEntities(account: string, profile: string, id: string): string;
  /** The address of the file that is saved for a track, which the player then reads here. */
  savedTrack(account: string, profile: string, id: string): string | null;

  /** The revision of that library; null without one. */
  libraryRevision(account: string, profile: string): number | null;

  /** What the last page opened the player with, as JSON, while its account is signed in. */
  loadOpening(): string | null;
  saveOpening(account: string, profile: string, opening: string): void;
  forgetOpening(): void;

  loadPlayer(account: string, profile: string): string | null;
  savePlayer(account: string, profile: string, player: string): void;

  savePlay(account: string, profile: string, id: string, play: string, open: boolean): void;
  /** Plays that ended and wait to be sent, the oldest first, as a list. */
  waitingPlays(account: string, profile: string, limit: number): string;
  removePlays(account: string, profile: string, ids: readonly string[]): void;
}

/** How the device is connected. `type` is as browsers name it; see `prefetchCount`. */
export interface ConnectionInfo {
  readonly online: boolean;
  readonly type: string;
}

/** What the host tells its player. */
export type HostEvent =
  | {
      readonly from: "page";
      readonly message: import("../protocol.ts").PageMessage;
    }
  /** An event of the native player, such as `playback://state`. */
  | {
      readonly from: "player";
      readonly event: string;
      readonly payload: unknown;
    }
  /** The library kept on this device changed. */
  | {
      readonly from: "library";
      readonly account: string;
      readonly profile: string;
    }
  | {
      readonly from: "network";
      readonly network: ConnectionInfo;
    }
  /** No page will open the player, which is to go on with what the last one had. */
  | {
      readonly from: "resume";
    }
  /** The user closed the app. */
  | {
      readonly from: "closed";
    };

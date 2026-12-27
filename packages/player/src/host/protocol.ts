import type {
  PlaybackCommand,
  PlaybackDevice,
  PlaybackDeviceKind,
  PlaybackQueueWire,
  PlaybackSession,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

import type { PlaybackConnectionState } from "../connect.ts";
import type { PlaybackFailure } from "../environment.ts";
import type { PlaybackSettings } from "../settings.ts";

// In native apps, the player runs in the app host independently of any webview page.
// Pages send user actions and display state updates over these IPC message types.

/** Connection ID representing the native host itself as the active player. */
export const HOST_CONNECTION_ID = "host";

/** Account and profile scope identifier (`profile` is `"owner"` or a profile ID). */
export interface HostScope {
  readonly account: string;
  readonly profile: string;
}

/** Device playback settings owned by the page and mirrored to the host. */
export type HostSettings = PlaybackSettings & {
  readonly deviceName: string;
};

/** Network connectivity and prefetch policy reported by the page. */
export interface HostNetwork {
  readonly online: boolean;
  /** Number of upcoming tracks to prefetch; see `prefetchCount`. */
  readonly prefetch: number;
}

/** Sent when a page attaches to the host player for an account and profile scope. */
export interface OpenMessage extends HostScope {
  readonly type: "open";
  readonly user: {
    readonly id: string;
    readonly locale?: string | undefined;
  };
  readonly deviceId: DeviceId;
  readonly deviceKind: PlaybackDeviceKind;
  readonly settings: HostSettings;
  readonly network: HostNetwork;
}

export type PageMessage =
  | OpenMessage
  /** Sent on sign-out to stop host playback and clear the active scope. */
  | {
      readonly type: "close";
    }
  | {
      readonly type: "settings";
      readonly settings: HostSettings;
    }
  | {
      readonly type: "network";
      readonly network: HostNetwork;
    }
  | {
      readonly type: "command";
      readonly command: PlaybackCommand;
    }
  | {
      readonly type: "transfer";
      readonly deviceId: DeviceId;
      readonly play?: boolean;
    }
  /** Immediate local device volume update from the page's volume slider. */
  | {
      readonly type: "volume";
      readonly volume: number;
    }
  | {
      readonly type: "rename";
      readonly name: string;
    }
  /** Sent when the page regains focus. */
  | {
      readonly type: "focus";
    }
  /** Pre-converted artwork data URL sent by the page for native system media controls. */
  | {
      readonly type: "artwork";
      readonly id: string;
      readonly url: string;
    }
  /** Flushes play history (ending the active play first when `finish` is true); acknowledged with `done`. */
  | {
      readonly type: "history";
      readonly id: number;
      readonly finish: boolean;
    };

/** Session snapshot sent by the host; `queue` is null when unchanged since the last view. */
export type HostSession = Omit<PlaybackSession, "state"> & {
  readonly state:
    | (Omit<NonNullable<PlaybackSession["state"]>, "queue"> & {
        readonly queue: PlaybackQueueWire | null;
      })
    | null;
};

/** Current playback view pushed to pages, with timestamps on this device's local clock. */
export interface ViewMessage {
  readonly type: "view";
  /** State of the host's upstream connection to the account's playback hub. */
  readonly connection: PlaybackConnectionState;
  readonly devices: PlaybackDevice[];
  /** Omitted until the host has received or initialized session state. */
  readonly session?: HostSession;
}

export type HostMessage = HostScope &
  (
    | ViewMessage
    /** Local device volume updated remotely by another device. */
    | {
        readonly type: "volume";
        readonly volume: number;
      }
    | {
        readonly type: "library";
        readonly revision: number | null;
      }
    | {
        readonly type: "jobs";
      }
    | {
        readonly type: "failure";
        readonly failure: PlaybackFailure;
      }
    | {
        readonly type: "done";
        readonly id: number;
      }
  );

/** Sent when the host player restarts and pages must re-send their `open` message. */
export interface RestartedMessage {
  readonly type: "restarted";
}

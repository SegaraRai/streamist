import type {
  DeviceId,
  PlaybackCommand,
  PlaybackDevice,
  PlaybackDeviceKind,
  PlaybackQueueWire,
  PlaybackSession,
} from "@streamist/core";

import type { UiMessage } from "#lib/i18n.ts";
import type { PlaybackConnectionState } from "#lib/playback/playback-connect.ts";
import type { DeviceSettings } from "#lib/settings/device-settings.ts";

// In the native apps, the player runs in the app's host, whether or not a page shows it. A page
// tells it what the user does and shows what it answers. These are the messages between them.

/** The connection that plays when it is the host itself. */
export const HOST_CONNECTION_ID = "host";

/** Whose playback it is, as the host names scopes: a profile is `owner` or an ID. */
export interface HostScope {
  readonly account: string;
  readonly profile: string;
}

/** The settings of this device that the player goes by. The page keeps them. */
export type HostSettings = Pick<
  DeviceSettings,
  "playbackQuality" | "normalization" | "gapless" | "volume"
> & {
  readonly deviceName: string;
};

/** What the page knows of the connection. */
export interface HostNetwork {
  readonly online: boolean;
  /** How many tracks to fetch ahead; see `prefetchCount`. */
  readonly prefetch: number;
}

/** A page of an account and profile is here: its playback is what the host is to have. */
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
  /** The user signed out: playback stops. */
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
  /** The volume of this device, at once for every step of the slider. */
  | {
      readonly type: "volume";
      readonly volume: number;
    }
  | {
      readonly type: "rename";
      readonly name: string;
    }
  /** The user came back to the page. */
  | {
      readonly type: "focus";
    }
  /** Artwork the page converted for the system's controls. */
  | {
      readonly type: "artwork";
      readonly id: string;
      readonly url: string;
    }
  /** Sends the history, after it ends the play under way with `finish`; answered with `done`. */
  | {
      readonly type: "history";
      readonly id: number;
      readonly finish: boolean;
    };

/** A session as the host tells it: without a queue that the page has already. */
export type HostSession = Omit<PlaybackSession, "state"> & {
  readonly state:
    | (Omit<NonNullable<PlaybackSession["state"]>, "queue"> & {
        readonly queue: PlaybackQueueWire | null;
      })
    | null;
};

/** How playback stands, with times on this device's clock. */
export interface ViewMessage {
  readonly type: "view";
  /** The host's connection to the account's hub. */
  readonly connection: PlaybackConnectionState;
  readonly devices: PlaybackDevice[];
  /** Absent until the host knows what plays. */
  readonly session?: HostSession;
}

export type HostMessage = HostScope &
  (
    | ViewMessage
    /** The volume of this device, changed by another one. */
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
        readonly type: "error";
        readonly error: UiMessage;
      }
    | {
        readonly type: "done";
        readonly id: number;
      }
  );

/** The host had to start its player over, which knows of no page now. */
export interface RestartedMessage {
  readonly type: "restarted";
}

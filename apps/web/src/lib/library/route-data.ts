import type { Collection, Track } from "@streamist/client";
import type { Session } from "@streamist/core/api";
import type { Profile, PublicLibraryEntity, User } from "@streamist/core/library";
import type { LibraryPart } from "@streamist/core/library-part";
import type { PlaybackSummary, PlayerView } from "@streamist/core/playback";

import type { AppPlatform } from "#lib/about/app-download.ts";
import type { DeviceSettings } from "#lib/settings/device-settings.ts";

export type SessionData = Session | null;

export type LibrarySnapshotData = {
  entities: PublicLibraryEntity[];
  revision: number;
  profileId?: string | null;
  /** Initial SSR payload for the page; omitted on the offline route, which uses local browser storage. */
  part?: LibraryPart | undefined;
};

/** Client environment hints read from browser cookies during SSR. */
export type BrowserHints = {
  /** Playback device ID from the device cookie, if initialized. */
  deviceId?: string | null;
  /** Whether the viewport uses the wide Now Playing layout. */
  wideScreen?: boolean;
  settings?: DeviceSettings;
  /** Fallback device display name before the user assigns a custom name. */
  defaultDeviceName?: string;
  /**
   * Native app that the browser can offer for download, or null if its OS has none. Always null in
   * the native apps; use `target` from `#platform/target` for the platform the client runs on.
   */
  downloadableApp?: AppPlatform | null;
};

export type LayoutRouteData = BrowserHints & {
  playback?: PlaybackSummary | null | undefined;
  /** Initial player state: null when idle, undefined when unavailable during SSR. */
  player?: PlayerView | null | undefined;
  session: SessionData;
  activeAccount: {
    id: User["id"];
    displayName: string;
    username: string;
  } | null;
  accounts: {
    id: User["id"];
    displayName: string;
    username: string;
  }[];
  librarySnapshot: LibrarySnapshotData | null;
  /** Account profiles and active profile ID, when loaded during SSR. */
  profiles: ProfilesData | null;
  /** Browser IANA time zone from the time-zone cookie, used for SSR date formatting. */
  timeZone: string;
  renderedAt: string;
  /** Set when the service worker opened the app from local data because the server was unreachable. */
  disconnected?: boolean;
};

export type ProfilesData = {
  profiles: Profile[];
  activeProfileId: string;
};

export function layoutRouteData(input: {
  playback?: PlaybackSummary | null | undefined;
  player?: PlayerView | null | undefined;
  hints?: BrowserHints;
  session: SessionData;
  librarySnapshot: LayoutRouteData["librarySnapshot"];
  profiles?: ProfilesData | null;
  timeZone?: string;
}): LayoutRouteData {
  const activeAccount = input.session
    ? {
        id: input.session.user.id,
        displayName: input.session.user.displayName,
        username: input.session.user.username,
      }
    : null;
  return {
    ...input.hints,
    session: input.session,
    player: input.player,
    playback: input.playback ?? null,
    activeAccount,
    accounts: activeAccount ? [activeAccount] : [],
    librarySnapshot: input.librarySnapshot,
    profiles: input.profiles ?? null,
    timeZone: input.timeZone ?? "UTC",
    renderedAt: new Date().toISOString(),
  };
}

export type HomeRouteData = {
  session: SessionData;
  tracks: Track[];
  recentlyAdded: Collection[];
  counts: {
    tracks: number;
    collections: number;
  };
  formattedDate: string;
};

export type CollectionListRouteData<Key extends "albums" | "artists" | "playlists"> = {
  total: number;
} & Record<Key, Collection[]>;

export type CollectionDetailRouteData = {
  detail: {
    collection: Collection;
    tracks: Track[];
  } | null;
};

export type TracksRouteData = {
  tracks: Track[];
  total: number;
};

export type SettingsRouteData = {
  session: SessionData;
};

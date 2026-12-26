import type { Collection, Track } from "@streamist/client";
import type { Session } from "@streamist/core/api";
import type { Profile, PublicLibraryEntity, User } from "@streamist/core/library";
import type { LibraryPart } from "@streamist/core/library-part";
import type { PlaybackSummary, PlayerView } from "@streamist/core/playback";

import type { DeviceSettings } from "#lib/settings/device-settings.ts";

export type SessionData = Session | null;

export type LibrarySnapshotData = {
  entities: PublicLibraryEntity[];
  revision: number;
  profileId?: string | null;
  /** Present when a large library came with only what the page the server rendered shows. */
  part?: LibraryPart | undefined;
};

/** What the browser said about itself in its cookies. */
export type BrowserHints = {
  /** Its ID as a playback device, once it has one. */
  deviceId?: string | null;
  /** Whether its screen shows the wide layout of Now Playing. */
  wideScreen?: boolean;
  settings?: DeviceSettings;
  /** The name the device has until it is given one. */
  defaultDeviceName?: string;
};

export type LayoutRouteData = BrowserHints & {
  playback?: PlaybackSummary | null | undefined;
  /** What the player shows; null when nothing plays, undefined when the server could not tell. */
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
  /** The account's profiles and the one the page views, when the server could read them. */
  profiles: ProfilesData | null;
  /** The browser's time zone as its cookie names it, for dates the server renders. */
  timeZone: string;
  renderedAt: string;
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

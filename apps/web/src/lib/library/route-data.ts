import type { LibraryPart, Profile, PublicLibraryEntity, Session, User } from "@streamist/core";

import type { Collection, Track } from "#lib/types.ts";

export type SessionData = Session | null;

export type LibrarySnapshotData = {
  entities: PublicLibraryEntity[];
  revision: number;
  profileId?: string | null;
  /** Present when a large library came with only what the page the server rendered shows. */
  part?: LibraryPart;
};

export type LayoutRouteData = {
  session: SessionData;
  fixtureProfile: "standard" | "empty" | "large" | null;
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
  session: SessionData;
  fixtureProfile?: LayoutRouteData["fixtureProfile"];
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
    session: input.session,
    fixtureProfile: input.fixtureProfile ?? null,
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

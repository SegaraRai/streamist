import type { PublicLibraryEntity, User } from "@streamist/core";

import type { Collection, Track } from "#lib/types.ts";

export type SessionData = {
  user: User;
  revision: number;
} | null;

export type LibrarySnapshotData = {
  entities: PublicLibraryEntity[];
  revision: number;
  profileId?: string | null;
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
  renderedAt: string;
};

export function layoutRouteData(input: {
  session: SessionData;
  fixtureProfile?: LayoutRouteData["fixtureProfile"];
  librarySnapshot: LayoutRouteData["librarySnapshot"];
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

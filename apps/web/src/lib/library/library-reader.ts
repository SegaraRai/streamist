import type { Collection, TagView, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryView } from "@streamist/core/library-part";
import type { TrackIdsRequest } from "@streamist/core/playback";

import type { Load } from "#lib/loading/load.ts";

import type { LibraryContents, WholeContents } from "./library-contents.ts";

/** An artist found by a name, with how many albums and tracks credit it. */
export interface NamedArtist {
  id: string;
  title: string;
  aliases: readonly string[];
  credits: number;
}

/** An album or artist to merge another into. */
export interface MergeTarget {
  id: string;
  title: string;
}

/** What playing a list or a collection plays. Searches are played from where they were answered. */
export type PlayedRequest = Exclude<TrackIdsRequest, { of: "search" }>;

/**
 * Answers what pages, dialogs and the player ask of the library. `DeviceLibrary` has all of it at
 * hand; `ServerLibrary` asks the server, and answers with what it has until then.
 */
export interface LibraryReader {
  /** What there is for a view. */
  stateOf(view: LibraryView): Load<WholeContents, LibraryContents>;
  /** Entities among which to look for one by its ID. */
  readonly entities: readonly PublicLibraryEntity[];

  track(id: string): Track | null;
  has(id: string): boolean;
  /** Lists the tracks that playing something plays, in order. */
  trackIds(request: PlayedRequest): Promise<readonly { id: string }[]>;

  /** A collection with all its tracks and what they name. */
  collectionContents(id: string): Promise<WholeContents>;
  /** An entity as it is now, with what it names. */
  entityContents(id: string): Promise<LibraryContents>;
  /** Finds collections by name; undefined where the device has all of them anyway. */
  readonly finder: ((kind: Collection["kind"], query: string) => Promise<Collection[]>) | undefined;
  /** The playlists that are known to have changed last, in any order. */
  readonly recentPlaylists: readonly Collection[];
  /** Finds the artists that have one of these names, or an alias alike. */
  artistsNamed(names: readonly string[]): Promise<readonly NamedArtist[]>;
  /** Finds the albums or artists to merge one into, those with the likest names first. */
  mergeTargets(kind: "album" | "artist", id: string): Promise<readonly MergeTarget[]>;

  allTags(): Promise<readonly TagView[]>;

  /** What downloading the files of these entities needs to know. */
  downloadEntities(ids: readonly string[]): Promise<readonly PublicLibraryEntity[]>;
}

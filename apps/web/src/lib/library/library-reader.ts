import type { Collection, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { KindCounts, LibraryPart, LibraryView } from "@streamist/core/library-part";
import type { TrackIdsRequest } from "@streamist/core/playback";

import type { Kept } from "#lib/loading/answers.svelte.ts";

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

/** What playing a list, a collection or the results of a search plays. */
export type PlayedRequest = TrackIdsRequest;

export type LibraryCounts = LibraryPart["counts"];

/** Lists collections of these kinds. */
export interface CollectionSubject {
  kinds: readonly Collection["kind"][];
  /** Lists what a search finds instead of everything. */
  query?: string;
  /** Lists what was changed last first. */
  order?: "recent";
}

/** Lists tracks: all, or what a search finds. */
export interface TrackSubject {
  query?: string;
}

/** What a view shows. */
export interface KeptView extends Kept<WholeContents, LibraryContents> {
  /** Has it read, before anything shows it. */
  ahead(): void;
  /** All of it as it is now, for a dialog or something to do with it. */
  whole(): Promise<WholeContents>;
}

/** A list of which only what is drawn need be there. */
export interface KeptList<T> extends Kept<ListItems<T>, ListItems<T>> {
  /** Tells what is drawn. */
  draw(start: number, end: number): void;
}

/** The items of a list, of which those that are `undefined` were not read yet. */
export interface ListItems<T> {
  items: readonly (T | undefined)[];
  /** How many there are of each kind; for a search, of every kind, whichever were asked for. */
  counts: KindCounts | null;
}

/**
 * Answers what pages, dialogs and the player ask of the library. `DeviceLibrary` has all of it at
 * hand; `ServerLibrary` asks the server, and answers with what it has until then.
 */
export interface LibraryReader {
  view(view: LibraryView): KeptView;
  tracks(subject: TrackSubject): KeptList<Track>;
  collections(subject: CollectionSubject): KeptList<Collection>;
  /** How much the library has, or null as long as nothing told. */
  readonly counts: LibraryCounts | null;

  /** Entities among which to look for one by its ID. */
  readonly entities: ReadonlyMap<string, PublicLibraryEntity>;
  /** A collection as anything shows it, for while its own page is on its way. */
  glimpse(id: string): Collection | undefined;
  track(id: string): Track | null;
  has(id: string): boolean;
  /** Lists the tracks that playing something plays, in order. */
  trackIds(request: PlayedRequest): Promise<readonly { id: string }[]>;

  /** An entity as it is now, with what it names. */
  entityContents(id: string): Promise<LibraryContents>;
  /** Finds collections by name; undefined where the device has all of them anyway. */
  readonly finder: ((kind: Collection["kind"], query: string) => Promise<Collection[]>) | undefined;
  /** Finds the artists that have one of these names, or an alias alike. */
  artistsNamed(names: readonly string[]): Promise<readonly NamedArtist[]>;
  /** Finds the albums or artists to merge one into, those with the likest names first. */
  mergeTargets(kind: "album" | "artist", id: string): Promise<readonly MergeTarget[]>;

  /** What downloading the files of these entities needs to know. */
  downloadEntities(ids: readonly string[]): Promise<readonly PublicLibraryEntity[]>;
}

import type { Collection, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type {
  KindCounts,
  LibraryPart,
  LibraryView,
  ListOrder,
  Shuffle,
} from "@streamist/core/library-part";
import type { TrackIdsRequest } from "@streamist/core/playback";

import type { Kept } from "#lib/loading/answers.svelte.ts";

import type { LibraryContents, WholeContents } from "./library-contents.ts";

/** Artist matched by name, with its album and track credit counts. */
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
  /** The artist line of an album, which tells albums of the same title apart. */
  artist?: string | undefined;
}

/** Playback source: a list, a collection, or search results. */
export type PlayedRequest = TrackIdsRequest;

export type LibraryCounts = LibraryPart["counts"];

/** Lists collections of these kinds. */
export interface CollectionSubject {
  kinds: readonly Collection["kind"][];
  /** Filter results by search query instead of listing all items. */
  query?: string;
  /** Lists in this order instead of the default one. */
  order?: ListOrder;
  /** Set for a menu that shows only the first few and reports failures itself. */
  brief?: true;
  /** Lists items picked at random instead of sorting all of them. */
  shuffle?: Shuffle;
}

/** Query for listing all tracks or search results. */
export interface TrackSubject {
  query?: string;
}

/** Reactive handle for a library view's loaded data. */
export interface KeptView extends Kept<WholeContents, LibraryContents> {
  /** Prefetches the view before it is rendered. */
  ahead(): void;
  /** Fetches the latest complete data for the view (e.g. for an edit dialog). */
  whole(): Promise<WholeContents>;
}

/** Paginated/virtualized list that only fetches rendered ranges. */
export interface KeptList<T> extends Kept<ListItems<T>, ListItems<T>> {
  /** Reports the currently rendered item range. */
  draw(start: number, end: number): void;
}

/** Sparse list of items; `undefined` entries have not been fetched yet. */
export interface ListItems<T> {
  items: readonly (T | undefined)[];
  /** Item counts per entity kind (for searches, includes counts for all kinds regardless of the active filter). */
  counts: KindCounts | null;
}

/**
 * Interface for reading library data for pages, dialogs, and playback. `DeviceLibrary` serves from
 * local data; `ServerLibrary` fetches from the server and serves cached data in the meantime.
 */
export interface LibraryReader {
  view(view: LibraryView): KeptView;
  tracks(subject: TrackSubject): KeptList<Track>;
  collections(subject: CollectionSubject): KeptList<Collection>;
  /** Known entity counts in the library, or null if not yet fetched. */
  readonly counts: LibraryCounts | null;

  /** Cached entities available for ID lookup. */
  readonly entities: ReadonlyMap<string, PublicLibraryEntity>;
  /** Cached collection summary, used while its full page is loading. */
  glimpse(id: string): Collection | undefined;
  track(id: string): Track | null;
  has(id: string): boolean;
  /** Returns the track IDs for a playback context in playback order. */
  trackIds(request: PlayedRequest): Promise<readonly { id: string }[]>;

  /** Fetches the latest entity by ID along with its referenced entities. */
  entityContents(id: string): Promise<LibraryContents>;
  /** Searches collections by name on the server; undefined when all collections are cached locally. */
  readonly finder: ((kind: Collection["kind"], query: string) => Promise<Collection[]>) | undefined;
  /** Finds artists matching any of the given names or aliases. */
  artistsNamed(names: readonly string[]): Promise<readonly NamedArtist[]>;
  /** Finds candidate merge targets for an album or artist, ranked by name similarity. */
  mergeTargets(kind: "album" | "artist", id: string): Promise<readonly MergeTarget[]>;

  /** Fetches the metadata required to export/download files for the given entities. */
  downloadEntities(ids: readonly string[]): Promise<readonly PublicLibraryEntity[]>;
}

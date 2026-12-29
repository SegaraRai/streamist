import type { Collection, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import { untrack } from "svelte";

import { readArtistsNamed, readEntities, readSimilar, readTrackIds } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { Answers, Asked } from "#lib/loading/answers.svelte.ts";
import { fresh, shown } from "#lib/loading/load.ts";
import type { ReportFailure } from "#lib/loading/turns.svelte.ts";

import { DAILY_ALBUMS, RECENTLY_ADDED } from "./home.ts";
import {
  hasAllTracks,
  libraryContents,
  type LibraryContents,
  type WholeContents,
} from "./library-contents.ts";
import type {
  CollectionSubject,
  KeptList,
  KeptView,
  LibraryCounts,
  LibraryReader,
  ListItems,
  MergeTarget,
  NamedArtist,
  PlayedRequest,
  TrackSubject,
} from "./library-reader.ts";
import {
  RemoteList,
  serverStretches,
  stretchOf,
  type ListStretch,
  type ListSubject,
  type ReadStretch,
} from "./remote-list.svelte.ts";
import { RemoteTracks } from "./remote-tracks.svelte.ts";
import { RemoteView, serverViews } from "./remote-view.svelte.ts";

/** Maximum number of collections returned for autocomplete queries. */
const FOUND_COLLECTIONS = 50;

/** Page size for recently modified items fetched for menus. */
const RECENT = 10;

const tracksOf = ({ tracks }: LibraryContents) => tracks;
const collectionsIn = ({ collections }: LibraryContents) => collections;

export interface ServerLibraryHost {
  readonly client: ClientContext;
  /** Callback invoked when a view or list fetch fails. */
  readonly onfail: ReportFailure;
  /** Callback invoked with artists returned by lookup queries. */
  readonly onartists: (artists: readonly { id: string; title: string }[]) => void;
}

class AskedView
  extends Asked<LibraryView, RemoteView, WholeContents, LibraryContents>
  implements KeptView
{
  ahead(): void {
    this.answers.ahead(this.request);
  }

  whole(): Promise<WholeContents> {
    return this.answers.of(this.request).whole();
  }
}

class AskedList<T>
  extends Asked<ListSubject, RemoteList<T>, ListItems<T>, ListItems<T>>
  implements KeptList<T>
{
  draw(start: number, end: number): void {
    this.answers.of(this.request).draw(start, end);
  }
}

/** Cache of paginated lists for one item type. Search lists are cached separately so typing does not evict page lists. */
class ServerLists<T extends { id: string }> {
  readonly read: ReadStretch<T>;
  readonly #lists: Answers<ListSubject, RemoteList<T>>;
  readonly #searches: Answers<ListSubject, RemoteList<T>>;

  constructor(read: ReadStretch<T>, onfail: ReportFailure) {
    this.read = read;
    const answers = () =>
      new Answers<ListSubject, RemoteList<T>>(
        (subject) =>
          new RemoteList(read, {
            subject,
            ...(subject.seed
              ? { stretch: DAILY_ALBUMS + RECENTLY_ADDED }
              : subject.brief
                ? { stretch: RECENT }
                : { onfail }),
          }),
      );
    this.#lists = answers();
    this.#searches = answers();
  }

  #among({ query }: ListSubject) {
    return query === undefined ? this.#lists : this.#searches;
  }

  /** Returns the reactive list handle for `subject`. */
  list(subject: ListSubject): KeptList<T> {
    return new AskedList(this.#among(subject), subject);
  }

  prime(subject: ListSubject, stretch: ListStretch<T>): void {
    this.#among(subject).of(subject).prime(stretch);
  }

  outdate(): void {
    this.#lists.outdate();
    this.#searches.outdate();
  }

  /** The items that any list has read. */
  find(matches: (item: T) => boolean): T[] {
    return [...this.#lists.all, ...this.#searches.all].flatMap(
      (list) => shown(list.state)?.items.find((item) => item && matches(item)) ?? [],
    );
  }
}

/**
 * Server-backed library reader that caches and deduplicates responses per query, seeded with SSR
 * data.
 */
export class ServerLibrary implements LibraryReader {
  /** On-demand track cache for playback. */
  readonly fetcher: RemoteTracks;

  counts = $state.raw<LibraryCounts | null>(null);

  readonly #host: ServerLibraryHost;
  readonly #views: Answers<LibraryView, RemoteView>;
  readonly #tracks: ServerLists<Track>;
  readonly #collections: ServerLists<Collection>;
  /** Entities fetched individually by ID (e.g. for resolving names). */
  #asked = $state.raw<ReadonlyMap<string, PublicLibraryEntity>>(new Map());
  #pending: readonly LibraryCommandEnvelope[] = [];

  constructor(host: ServerLibraryHost) {
    this.#host = host;
    const client = () => host.client;
    const onfail = (error: unknown) => {
      host.onfail(error);
    };
    const pending = () => this.#pending;
    const read = serverViews(client);
    this.#views = new Answers(
      (name) =>
        new RemoteView(name, {
          read,
          onanswer: ({ counts }) => {
            this.counts = counts;
          },
          // Components that show tags report failures themselves, so do not report them globally.
          onfail: name === "settings" ? undefined : onfail,
          get pending() {
            return pending();
          },
        }),
    );
    this.#tracks = new ServerLists(serverStretches(client, tracksOf), onfail);
    this.#collections = new ServerLists(serverStretches(client, collectionsIn), onfail);
    this.fetcher = new RemoteTracks({
      tracks: async (ids) => libraryContents(await readEntities(client(), ids, "names")).tracks,
      ids: (request) => readTrackIds(client(), request),
    });
  }

  /** Seeds caches with initial SSR data. */
  prime(entities: readonly PublicLibraryEntity[], part: LibraryPart, revision: number): void {
    const contents = libraryContents(entities, part);
    this.counts = part.counts;
    // Seed the track cache so the player can display tracks on any page.
    this.fetcher.remember(contents.tracks);
    if (!part.lists) {
      this.#views.of(part.view).prime(
        {
          entities,
          part,
        },
        !hasAllTracks(contents, part.view),
      );
      return;
    }
    const counts = part.search?.counts ?? part.counts;
    for (const { kinds, order, ids } of part.lists) {
      const stretch = {
        ...part,
        entities,
        revision,
        ids,
        counts,
        total: kinds.reduce((sum, kind) => sum + counts[kind], 0),
      };
      const query = part.search && {
        query: part.search.query,
      };
      if (kinds.includes("track")) {
        this.#tracks.prime({ kinds, ...query }, stretchOf(stretch, tracksOf));
      } else {
        this.#collections.prime(
          { kinds, ...query, ...(order && { order }) },
          stretchOf(stretch, collectionsIn),
        );
      }
    }
  }

  /** Handles a library revision change: re-fetches active views immediately and marks cached ones stale. */
  changed(): void {
    this.fetcher.renew();
    this.#views.outdate();
    this.#tracks.outdate();
    this.#collections.outdate();
  }

  /** Applies pending local edits to cached views. */
  edited(pending: readonly LibraryCommandEnvelope[]): void {
    const known = new Set(this.#pending.map(({ commandId }) => commandId));
    const added = pending.filter(({ commandId }) => !known.has(commandId));
    this.#pending = pending;
    for (const view of untrack(() => this.#views.all)) {
      view.edited(added);
    }
  }

  view(name: LibraryView): KeptView {
    return new AskedView(this.#views, name);
  }

  tracks({ query }: TrackSubject): KeptList<Track> {
    return this.#tracks.list({
      kinds: ["track"],
      ...(query !== undefined && { query }),
    });
  }

  collections({ kinds, query, order, seed, brief }: CollectionSubject): KeptList<Collection> {
    // Use a canonical query shape so the cache key matches.
    return this.#collections.list({
      kinds,
      ...(query !== undefined && { query }),
      ...(order && { order }),
      ...(seed && { seed }),
      ...(brief && { brief }),
    });
  }

  glimpse(id: string): Collection | undefined {
    const known = [
      ...this.#collections.find((collection) => collection.id === id),
      ...this.#views.all.flatMap(
        ({ contents }) => contents?.collections.find((collection) => collection.id === id) ?? [],
      ),
    ];
    // Views that only reference a collection do not include its track count.
    return known.find(({ trackCount }) => trackCount !== undefined) ?? known[0];
  }

  /** Merged entity map from ID lookups and newer view snapshots. */
  readonly #entities = $derived.by(
    () =>
      new Map([
        ...this.#asked,
        ...this.#views.shown
          .toReversed()
          .flatMap(({ contents }) => contents?.entities ?? [])
          .map((entity) => [entity.id as string, entity] as const),
      ]),
  );

  get entities(): ReadonlyMap<string, PublicLibraryEntity> {
    return this.#entities;
  }

  track(id: string): Track | null {
    return this.fetcher.track(id);
  }

  /** Assumed until a track turns out to be missing. */
  has(id: string): boolean {
    return !this.fetcher.misses(id);
  }

  async trackIds(request: PlayedRequest): Promise<readonly { id: string }[]> {
    const playable = "id" in request ? this.#playable(request.id) : null;
    return (
      playable ??
      (await this.fetcher.ids(request)).map((id) => ({
        id,
      }))
    );
  }

  /** The tracks of a collection, if the open page has all of them. */
  #playable(id: string): readonly Track[] | null {
    const contents = fresh(this.view(`collection:${id}`).state);
    const collection = contents?.collections.find((each) => each.id === id);
    if (!contents || !collection) {
      return null;
    }
    const byId = new Map(contents.tracks.map((track) => [track.id, track]));
    const tracks = collection.trackIds.flatMap((trackId) => byId.get(trackId) ?? []);
    return collection.trackCount !== undefined && tracks.length >= collection.trackCount
      ? tracks
      : null;
  }

  async entityContents(id: string): Promise<LibraryContents> {
    return (
      fresh(this.view(`collection:${id}`).state) ??
      libraryContents(await readEntities(this.#host.client, [id], "names"))
    );
  }

  readonly finder = async (kind: Collection["kind"], query: string): Promise<Collection[]> => {
    const typed = query.trim();
    const { items } = await this.#collections.read(
      {
        kinds: [kind],
        ...(typed ? { query: typed } : kind === "playlist" ? { order: "recent" } : {}),
      },
      {
        offset: 0,
        limit: FOUND_COLLECTIONS,
      },
      new AbortController().signal,
    );
    const found = [...items];
    if (kind === "artist") {
      this.#host.onartists(found);
    }
    return found;
  };

  async artistsNamed(names: readonly string[]): Promise<readonly NamedArtist[]> {
    const artists = await readArtistsNamed(this.#host.client, names);
    this.#host.onartists(artists);
    return artists;
  }

  async mergeTargets(kind: "album" | "artist", id: string): Promise<readonly MergeTarget[]> {
    const { client } = this.#host;
    const { collections } = await readSimilar(client, kind, id);
    if (kind === "artist" || collections.length === 0) {
      return collections;
    }
    const ids = collections.map((collection) => collection.id);
    const albums = new Map(
      libraryContents(await readEntities(client, ids, "names")).collections.map((album) => [
        album.id,
        album,
      ]),
    );
    return collections.map((collection) => ({
      ...collection,
      artist: albums.get(collection.id)?.artist,
    }));
  }

  downloadEntities(ids: readonly string[]): Promise<readonly PublicLibraryEntity[]> {
    return readEntities(this.#host.client, ids, "contents");
  }

  /** Fetches the given entities by ID so they are available in `entities`. */
  async askNames(ids: readonly string[]): Promise<void> {
    const named = await readEntities(this.#host.client, ids, "names");
    this.#asked = new Map([...this.#asked, ...named.map((entity) => [entity.id, entity] as const)]);
  }

  /** Fetches images for the given collections into `entities` even when their pages are closed. */
  async askImages(ownerIds: readonly string[]): Promise<void> {
    const contents = await readEntities(this.#host.client, ownerIds, "contents");
    const owners = new Set(ownerIds);
    this.#asked = new Map([
      // Deleted entities are omitted from the response.
      ...[...this.#asked].filter(
        ([, entity]) => entity.entityType !== "image" || !owners.has(entity.owner.id),
      ),
      ...contents.map((entity) => [entity.id, entity] as const),
    ]);
  }
}

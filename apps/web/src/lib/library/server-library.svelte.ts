import type { Collection, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import { untrack } from "svelte";

import { readArtistsNamed, readEntities, readSimilar, readTrackIds } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { Answers } from "#lib/loading/answers.svelte.ts";
import { fresh, shown } from "#lib/loading/load.ts";
import type { ReportFailure } from "#lib/loading/turns.svelte.ts";

import { hasAllTracks, libraryContents, type LibraryContents } from "./library-contents.ts";
import type {
  CollectionSubject,
  KeptList,
  KeptView,
  LibraryCounts,
  LibraryReader,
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

/** Collections offered for a name typed. */
const FOUND_COLLECTIONS = 50;

/** Items read at a time of what was changed last, for menus, which offer fewer. */
const RECENT = 10;

const IDLE = {
  status: "idle",
} as const;

const tracksOf = ({ tracks }: LibraryContents) => tracks;
const collectionsIn = ({ collections }: LibraryContents) => collections;

export interface ServerLibraryHost {
  readonly client: ClientContext;
  /** Told of pages and lists that could not be read. */
  readonly onfail: ReportFailure;
  /** Told of artists that were offered to choose from. */
  readonly onartists: (artists: readonly { id: string; title: string }[]) => void;
}

/** Lists of one type of items. Searches are apart, so that typing does not drop the lists of pages. */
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
            ...(subject.order === "recent" ? { stretch: RECENT } : { onfail }),
          }),
      );
    this.#lists = answers();
    this.#searches = answers();
  }

  #among({ query }: ListSubject) {
    return query === undefined ? this.#lists : this.#searches;
  }

  /** The list of `subject` for a page to show. */
  list(subject: ListSubject): KeptList<T> {
    const lists = this.#among(subject);
    const known = () => lists.known(subject)?.state ?? IDLE;
    return {
      get state() {
        lists.ask(subject);
        return known();
      },
      get known() {
        return known();
      },
      retry() {
        lists.of(subject).retry();
      },
      ahead() {
        lists.ask(subject);
      },
      hold: () => lists.hold(subject),
      draw(start, end) {
        lists.of(subject).draw(start, end);
      },
    };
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
 * Asks the server, and keeps the answers for what shows them. There is one for each request, and what
 * the page came with is put among them.
 */
export class ServerLibrary implements LibraryReader {
  /** Fetches tracks one by one, for playing them. */
  readonly fetcher: RemoteTracks;

  /** Counts the times that the library is known to have changed. */
  version = $state(0);
  counts = $state.raw<LibraryCounts | null>(null);

  readonly #host: ServerLibraryHost;
  readonly #views: Answers<LibraryView, RemoteView>;
  readonly #tracks: ServerLists<Track>;
  readonly #collections: ServerLists<Collection>;
  /** What was asked for by ID, such as to name it. */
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
          // Tags tell of it where they are shown.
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

  /** Takes what the page came with. */
  prime(entities: readonly PublicLibraryEntity[], part: LibraryPart, revision: number): void {
    const contents = libraryContents(entities, part);
    this.counts = part.counts;
    // The player shows some of them, whichever page this is.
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
    for (const { kinds, ids } of part.lists) {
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
        this.#collections.prime({ kinds, ...query }, stretchOf(stretch, collectionsIn));
      }
    }
  }

  /** The library changed: what is shown is read again now, and the rest once it is shown. */
  changed(): void {
    this.fetcher.renew();
    this.#views.outdate();
    this.#tracks.outdate();
    this.#collections.outdate();
    this.version += 1;
  }

  /** Shows edits that wait to be sent. */
  edited(pending: readonly LibraryCommandEnvelope[]): void {
    const known = new Set(this.#pending.map(({ commandId }) => commandId));
    const added = pending.filter(({ commandId }) => !known.has(commandId));
    this.#pending = pending;
    for (const view of untrack(() => this.#views.all)) {
      view.edited(added);
    }
  }

  view(name: LibraryView): KeptView {
    const views = this.#views;
    const known = () => views.known(name)?.state ?? IDLE;
    return {
      get state() {
        views.ask(name);
        return known();
      },
      get known() {
        return known();
      },
      retry() {
        views.of(name).retry();
      },
      ahead() {
        views.ask(name);
      },
      hold: () => views.hold(name),
      whole: () => views.of(name).whole(),
    };
  }

  tracks({ query }: TrackSubject): KeptList<Track> {
    return this.#tracks.list({
      kinds: ["track"],
      ...(query !== undefined && { query }),
    });
  }

  collections({ kinds, query, order }: CollectionSubject): KeptList<Collection> {
    // Written alike, so that the same list is found.
    return this.#collections.list({
      kinds,
      ...(query !== undefined && { query }),
      ...(order && { order }),
    });
  }

  glimpse(id: string): Collection | undefined {
    const known = [
      ...this.#collections.find((collection) => collection.id === id),
      ...this.#views.all.flatMap(
        ({ contents }) => contents?.collections.find((collection) => collection.id === id) ?? [],
      ),
    ];
    // Where a page only names it, how many tracks it has is not told.
    return known.find(({ trackCount }) => trackCount !== undefined) ?? known[0];
  }

  /** What was asked for by ID, and what pages show, which is newer. */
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
    const contents = fresh(this.view(`collection:${id}`).known);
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
      fresh(this.view(`collection:${id}`).known) ??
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
    return (await readSimilar(this.#host.client, kind, id)).collections;
  }

  downloadEntities(ids: readonly string[]): Promise<readonly PublicLibraryEntity[]> {
    return readEntities(this.#host.client, ids, "contents");
  }

  /** Has `entities` know these by name. */
  async askNames(ids: readonly string[]): Promise<void> {
    const named = await readEntities(this.#host.client, ids, "names");
    this.#asked = new Map([...this.#asked, ...named.map((entity) => [entity.id, entity] as const)]);
  }

  /** Has `entities` know the images of these collections, whose page may not be open. */
  async askImages(ownerIds: readonly string[]): Promise<void> {
    const contents = await readEntities(this.#host.client, ownerIds, "contents");
    const owners = new Set(ownerIds);
    this.#asked = new Map([
      // Those that are gone since are not told of.
      ...[...this.#asked].filter(
        ([, entity]) => entity.entityType !== "image" || !owners.has(entity.owner.id),
      ),
      ...contents.map((entity) => [entity.id, entity] as const),
    ]);
  }
}

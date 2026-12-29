import type { Collection, TagView, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import type { TrackIdsRequest } from "@streamist/core/playback";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import { readArtistsNamed, readEntities, readList, readSimilar, readTrackIds } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { fresh, shown, type Load, type Loadable, type Reading } from "#lib/loading/load.ts";
import type { ReportFailure } from "#lib/loading/turns.svelte.ts";

import {
  NO_LIBRARY,
  asWhole,
  hasAllTracks,
  libraryContents,
  partOf,
  shownOf,
  type LibraryContents,
  type WholeContents,
} from "./library-contents.ts";
import type { LibraryReader, MergeTarget, NamedArtist } from "./library-reader.ts";
import { RemoteList, serverStretches } from "./remote-list.svelte.ts";
import { RemotePart, serverViews, type ReadView } from "./remote-part.svelte.ts";
import { RemoteTracks } from "./remote-tracks.svelte.ts";

/** Collections offered for a name typed. */
const FOUND_COLLECTIONS = 50;

/** Playlists read for menus, which offer fewer. */
const RECENT_PLAYLISTS = 10;

export interface ServerLibraryHost {
  readonly client: ClientContext;
  /** Told of pages and lists that could not be read. */
  readonly onfail: ReportFailure;
  /** Told of artists that were offered to choose from. */
  readonly onartists: (artists: readonly { id: string; title: string }[]) => void;
}

/** Asks the server, and holds what the open page, its dialogs and the player show of the answers. */
export class ServerLibrary implements LibraryReader {
  /** Lists of pages, kept so that returning to one shows it where it was left. */
  readonly trackList: RemoteList<Track>;
  readonly foundTracks: RemoteList<Track>;
  readonly foundCollections: RemoteList<Collection>;
  readonly collectionLists: Readonly<Record<Collection["kind"], RemoteList<Collection>>>;
  /** What the open page shows, apart from lists. */
  readonly page: RemotePart;
  /** Fetches tracks one by one, for playing them. */
  readonly tracks: RemoteTracks;

  /** Counts the times that the library is known to have changed. */
  version = $state(0);
  /** What the page came with, for as long as the server has not answered. */
  seed = $state.raw<LibraryContents>(NO_LIBRARY);
  /** How much the page that came last said there is. */
  #countsBefore = $state.raw<LibraryPart["counts"] | null>(null);

  readonly #host: ServerLibraryHost;
  readonly #readView: ReadView;
  readonly #tagPart: RemotePart;
  readonly #recentPlaylists: RemoteList<Collection>;
  /** Titles of entities that were asked for by ID. */
  readonly #titles = new SvelteMap<string, string>();
  /** Images that uploads look for while the page of their owner is not open. */
  #uploaded: readonly PublicLibraryEntity[] = [];

  constructor(host: ServerLibraryHost) {
    this.#host = host;
    const client = () => host.client;
    const onfail = (error: unknown) => {
      host.onfail(error);
    };

    const tracks = serverStretches(client, (contents) => contents.tracks);
    this.trackList = new RemoteList(tracks, { onfail });
    this.foundTracks = new RemoteList(tracks, { onfail });

    const collections = serverStretches(client, (contents) => contents.collections);
    this.foundCollections = new RemoteList(collections, { onfail });
    this.collectionLists = {
      album: new RemoteList(collections, { onfail }),
      artist: new RemoteList(collections, { onfail }),
      playlist: new RemoteList(collections, { onfail }),
    };
    this.#recentPlaylists = new RemoteList(collections, {
      stretch: RECENT_PLAYLISTS,
    });

    this.#readView = serverViews(client);
    this.page = new RemotePart(this.#readView, onfail);
    this.#tagPart = new RemotePart(this.#readView);

    this.tracks = new RemoteTracks({
      tracks: async (ids) => libraryContents(await readEntities(client(), ids, "names")).tracks,
      ids: (request) => readTrackIds(client(), request),
    });
  }

  /** The library changed: what is shown is read again by those that show it. */
  changed(): void {
    this.#countsBefore = untrack(() => this.counts);
    this.seed = NO_LIBRARY;
    this.tracks.renew();
    for (const read of [
      this.page,
      this.#tagPart,
      this.trackList,
      this.foundTracks,
      this.foundCollections,
      this.#recentPlaylists,
      ...Object.values(this.collectionLists),
    ]) {
      read.outdate();
    }
    this.version += 1;
  }

  /** Shows edits that wait to be sent. */
  edited(pending: readonly LibraryCommandEnvelope[]): void {
    this.page.edited(pending);
    this.#tagPart.edited(pending);
  }

  stateOf(view: LibraryView): Load<WholeContents, LibraryContents> {
    const state = this.#partOf(view).stateOf(view);
    // What the page came with does until the server answers.
    if (shown(state) !== null || shownOf(this.seed, view) === "pending") {
      return state;
    }
    const reading: Reading =
      state.status === "failed"
        ? state
        : {
            status: "loading",
          };
    return hasAllTracks(this.seed, view)
      ? {
          status: "ready",
          value: asWhole(this.seed),
          refresh: reading,
        }
      : {
          status: "partial",
          value: this.seed,
          rest: reading,
        };
  }

  #partOf(view: LibraryView): RemotePart {
    return view === "settings" ? this.#tagPart : this.page;
  }

  /** Tries to read `view` again. */
  retry(view: LibraryView): void {
    this.#partOf(view).refresh();
  }

  /** How much the library has, as far as any page told. */
  get counts(): LibraryPart["counts"] | null {
    const { contents } = this.page;
    return (
      (contents && partOf(contents)?.counts) ?? partOf(this.seed)?.counts ?? this.#countsBefore
    );
  }

  /** A collection as a list or another page shows it, for while its own page is on its way. */
  glimpse(kind: Collection["kind"], id: string): Collection | undefined {
    const known = [
      shown(this.collectionLists[kind].state)?.items ?? [],
      this.page.contents?.collections ?? [],
      shown(this.foundCollections.state)?.items ?? [],
      this.seed.collections,
    ].flatMap(
      (collections) => collections.find((each) => each?.id === id && each.kind === kind) ?? [],
    );
    // Where a page only names it, how many tracks it has is not told.
    return known.find(({ trackCount }) => trackCount !== undefined) ?? known[0];
  }

  get entities(): readonly PublicLibraryEntity[] {
    return [...(this.page.contents?.entities ?? []), ...this.seed.entities, ...this.#uploaded];
  }

  /** The page came with tracks that no later answer has, such as those that played last. */
  readonly #seedTracks = $derived.by(
    () => new Map(this.seed.tracks.map((track) => [track.id, track])),
  );

  track(id: string): Track | null {
    return this.tracks.track(id) ?? this.#seedTracks.get(id) ?? null;
  }

  /** Assumed until a track turns out to be missing. */
  has(id: string): boolean {
    return !this.tracks.misses(id);
  }

  async trackIds(request: TrackIdsRequest): Promise<readonly { id: string }[]> {
    const playable = "id" in request ? this.#playable(request.id) : null;
    return playable ?? (await this.tracks.ids(request)).map((id) => ({ id }));
  }

  /** The tracks of a collection, if the open page has all of them. */
  #playable(id: string): readonly Track[] | null {
    const contents = fresh(this.page.stateOf(`collection:${id}`));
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

  async collectionContents(id: string): Promise<WholeContents> {
    const view = `collection:${id}` as const;
    return fresh(this.page.stateOf(view)) ?? (await this.#ask(view));
  }

  async allTags(): Promise<readonly TagView[]> {
    return (await this.#ask("settings")).tags;
  }

  async entityContents(id: string): Promise<LibraryContents> {
    return (
      fresh(this.page.stateOf(`collection:${id}`)) ??
      libraryContents(await readEntities(this.#host.client, [id], "names"))
    );
  }

  async #ask(view: LibraryView): Promise<WholeContents> {
    const { entities, part } = await this.#readView(view, new AbortController().signal);
    return asWhole(libraryContents(entities, part));
  }

  readonly finder = async (kind: Collection["kind"], query: string): Promise<Collection[]> => {
    const q = query.trim();
    const {
      entities,
      ids,
      total: _total,
      counts,
      revision: _revision,
      ...tracked
    } = await readList(this.#host.client, {
      kinds: [kind],
      offset: 0,
      limit: FOUND_COLLECTIONS,
      ...(q ? { q } : kind === "playlist" ? { order: "recent" } : {}),
    });
    const { collections } = libraryContents(entities, {
      view: "none",
      counts: {
        ...counts,
        tag: 0,
      },
      ...tracked,
    });
    const byId = new Map(collections.map((collection) => [collection.id, collection]));
    const found = ids.flatMap((id) => byId.get(id) ?? []);
    if (kind === "artist") {
      this.#host.onartists(found);
    }
    return found;
  };

  get recentPlaylists(): readonly Collection[] {
    return (shown(this.#recentPlaylists.state)?.items ?? []).filter((item) => item !== undefined);
  }

  /** Whether `recentPlaylists` are there. */
  get recentPlaylistsLoading(): Loadable {
    return this.#recentPlaylists;
  }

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

  /** Has all tags read, and read again when the library changed. Call it in an effect. */
  readTags(): void {
    this.#follow(() => {
      this.#tagPart.open("settings");
    });
  }

  /** The same for `recentPlaylists`. */
  readRecentPlaylists(): void {
    this.#follow(() => {
      this.#recentPlaylists.open({
        kinds: ["playlist"],
        order: "recent",
      });
    });
  }

  /** Opens what components share, for each that shows it: it is read only if that is needed. */
  #follow(open: () => void): void {
    // Reading the version has the effect run again after each change.
    if (this.version >= 0) {
      untrack(open);
    }
  }

  /** Has `titles` know these entities. */
  async readTitles(ids: readonly string[]): Promise<void> {
    for (const entity of await readEntities(this.#host.client, ids, "names")) {
      this.#titles.set(
        entity.id,
        "title" in entity ? entity.title : "name" in entity ? entity.name : "",
      );
    }
  }

  get titles(): Pick<ReadonlyMap<string, string>, "get"> {
    return this.#titles;
  }

  /** Has `entities` hold the images of collections whose page is not open. */
  async readImages(ownerIds: readonly string[]): Promise<void> {
    this.#uploaded = await readEntities(this.#host.client, ownerIds, "contents");
  }
}

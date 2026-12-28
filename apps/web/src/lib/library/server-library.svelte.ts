import type { Collection, TagView, Track } from "@streamist/client";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import type { TrackIdsRequest } from "@streamist/core/playback";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import { readArtistsNamed, readEntities, readList, readSimilar, readTrackIds } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";

import { NO_LIBRARY, libraryContents, type LibraryContents } from "./library-contents.ts";
import type { LibraryReader, MergeTarget, NamedArtist } from "./library-reader.ts";
import { RemoteList, serverStretches, type ReportFailure } from "./remote-list.svelte.ts";
import { RemotePart, serverViews, type ReadView } from "./remote-part.svelte.ts";
import { RemoteTracks } from "./remote-tracks.svelte.ts";

/** Collections offered for a name typed. */
const FOUND_COLLECTIONS = 50;

/** Playlists come with all their entries. */
const FOUND_PLAYLISTS = 20;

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

  readonly #host: ServerLibraryHost;
  readonly #readView: ReadView;
  readonly #tagPart: RemotePart;
  readonly #recentPlaylists: RemoteList<Collection>;
  /** Titles of entities that were asked for by ID. */
  readonly #titles = new SvelteMap<string, string>();
  /** Images that uploads look for while the page of their owner is not open. */
  #uploaded: readonly PublicLibraryEntity[] = [];
  /** The version at which each thing that components share was last read. */
  readonly #readAt = new Map<object, number>();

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
    this.seed = NO_LIBRARY;
    this.tracks.renew();
    this.version += 1;
  }

  /** Shows edits that wait to be sent. */
  edited(pending: readonly LibraryCommandEnvelope[]): void {
    this.page.edited(pending);
    this.#tagPart.edited(pending);
  }

  contentsOf(view: LibraryView): LibraryContents {
    const part = view === "settings" ? this.#tagPart : this.page;
    return (!part.failed && part.contentsOf(view)) || this.seed;
  }

  get entities(): readonly PublicLibraryEntity[] {
    return [...(this.page.contents?.entities ?? []), ...this.seed.entities, ...this.#uploaded];
  }

  track(id: string): Track | null {
    return this.tracks.track(id);
  }

  /** Assumed until a track turns out to be missing. */
  has(id: string): boolean {
    return !this.tracks.misses(id);
  }

  async trackIds(request: TrackIdsRequest): Promise<readonly { id: string }[]> {
    const shown = "id" in request ? this.#playable(request.id) : null;
    return shown ?? (await this.tracks.ids(request)).map((id) => ({ id }));
  }

  /** The tracks of a collection, if the open page has all of them. */
  #playable(id: string): readonly Track[] | null {
    const contents = this.page.contentsOf(`collection:${id}`);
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

  async collectionContents(id: string): Promise<LibraryContents> {
    const view = `collection:${id}` as const;
    return this.page.contentsOf(view) ?? (await this.#ask(view));
  }

  async allTags(): Promise<readonly TagView[]> {
    return (await this.#ask("settings")).tags;
  }

  async #ask(view: LibraryView): Promise<LibraryContents> {
    const { entities, part } = await this.#readView(view, new AbortController().signal);
    return libraryContents(entities, part);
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
      limit: kind === "playlist" ? FOUND_PLAYLISTS : FOUND_COLLECTIONS,
      ...(q ? { q } : kind === "playlist" ? { order: "recent" } : {}),
    });
    const { collections } = libraryContents(entities, {
      view: "none",
      counts,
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
    const { ready, failed, items } = this.#recentPlaylists;
    return ready && !failed ? items.filter((item) => item !== undefined) : [];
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
    this.#readShared(this.#tagPart, () => {
      this.#tagPart.open("settings");
    });
  }

  /** The same for `recentPlaylists`. */
  readRecentPlaylists(): void {
    this.#readShared(this.#recentPlaylists, () => {
      this.#recentPlaylists.open({
        kinds: ["playlist"],
        order: "recent",
      });
    });
  }

  #readShared(shared: { refresh(): void }, open: () => void): void {
    const { version } = this;
    const readAt = this.#readAt.get(shared);
    if (readAt === version) {
      return;
    }
    this.#readAt.set(shared, version);
    untrack(() => {
      if (readAt === undefined) {
        open();
      } else {
        shared.refresh();
      }
    });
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

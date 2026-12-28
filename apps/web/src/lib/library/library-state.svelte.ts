import { browser, version as release } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Collection, Job, TagView, Track } from "@streamist/client";
import {
  albumAttachments,
  artistNameKey,
  tagNameKey,
  type MediaQuality,
  type PublicAttachment,
  type PublicImage,
  type PublicLibraryEntity,
  type PublicPlaylist,
  type User,
} from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";
import type { TrackIdsRequest } from "@streamist/core/playback";
import { sortByNameSimilarity } from "@streamist/core/text";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import {
  enqueueLibraryCommand,
  readArtistsNamed,
  readEntities,
  readList,
  readSimilar,
  readTrackIds,
  uuidV7,
} from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import {
  NO_LIBRARY,
  libraryContents,
  partOf,
  type LibraryContents,
} from "#lib/library/library-contents.ts";
import {
  applyPendingCommands,
  isPendingEntry,
  readableCommands,
} from "#lib/library/pending-commands.ts";
import { RemoteList, serverStretches } from "#lib/library/remote-list.svelte.ts";
import { RemotePart, serverViews } from "#lib/library/remote-part.svelte.ts";
import { RemoteTracks } from "#lib/library/remote-tracks.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";
import { exportArchive, saveMedia, saveMediaPath } from "#lib/offline/media-download.ts";
import { savedEntities } from "#lib/offline/saved-entities.ts";
import { SavedLibrary, type SavedLibraryStorage } from "#lib/offline/saved-library.svelte.ts";
import type { ImportState } from "#lib/upload/import-state.svelte.ts";
import { platform } from "#platform/client";

/** Collections offered for a name typed. */
const FOUND_COLLECTIONS = 50;
const FOUND_PLAYLISTS = 20;

/** Playlists read for menus, which offer fewer. */
const RECENT_PLAYLISTS = 10;

type ImageOwner = {
  type: "album" | "artist" | "playlist";
  id: string;
};

function requireSentEntries(...entryIds: string[]): void {
  if (entryIds.some(isPendingEntry)) {
    throw new LocalizedError(
      msg`Tracks added while offline can be moved or removed once you are online again.`,
    );
  }
}

/** Host interface required by `LibraryState` from `AppState`. */
export interface LibraryHost {
  readonly client: ClientContext;
  readonly user: User | null;
  readonly online: boolean;
  readonly activeProfile: { readonly policyRevision: number } | null;
  readonly offline: { readonly available: boolean; isSaved(trackId: string): boolean };
  readonly imports: Pick<ImportState, "uploading" | "commit" | "handOver" | "convertsLocally">;
  sync(): Promise<void>;
  /** Flushes queued commands and pulls server updates, surfacing errors in app state. */
  syncInBackground(): void;
  refreshMediaReadiness(): Promise<boolean>;
  /** Told of a request that failed, whether the server is out of reach or could not answer. */
  readFailed(error: unknown): void;
}

/**
 * Reactive state and command API for the active profile's library. Seeded identically during SSR
 * and hydration, then backed by the local IndexedDB cache and kept in sync with the server.
 */
export class LibraryState {
  /**
   * In native apps the whole library. In browsers, what the page came with, for as long as the server
   * has not answered.
   */
  #held = $state.raw<LibraryContents>(NO_LIBRARY);
  /** Import job summaries (tracked separately from library entities). */
  jobs = $state<Job[]>([]);
  /** Whether what this device has of the library is loaded. */
  status = $state<"idle" | "loading" | "ready" | "error">("idle");
  source = $state<"network" | "cache">("network");

  /** Counts the times that the library on the server is known to have changed. */
  version = $state(0);

  /** Lists of pages, kept so that returning to one shows it where it was left. */
  readonly trackList: RemoteList<Track>;
  readonly foundTracks: RemoteList<Track>;
  readonly foundCollections: RemoteList<Collection>;
  readonly collectionLists: Readonly<Record<Collection["kind"], RemoteList<Collection>>>;
  /** What the open page shows, apart from lists. */
  readonly page: RemotePart;
  /** What a browser keeps for showing saved tracks offline; null in native apps. */
  readonly saved: SavedLibrary | null;

  readonly #tagPart: RemotePart;
  readonly #recentPlaylists: RemoteList<Collection>;
  readonly #fetched: RemoteTracks;
  /** Names of artists that dialogs offered or show, by ID. */
  readonly #artistNames = new SvelteMap<string, string>();
  /** Titles of entities that were asked for by ID. */
  readonly #titles = new SvelteMap<string, string>();
  /** Images that uploads look for while the page of their owner is not open. */
  #uploaded: readonly PublicLibraryEntity[] = [];
  /** Commands that wait to be sent, as of the last `reload`. */
  #unsent: ReadonlySet<string> = new Set();
  #revision = 0;

  readonly #host: LibraryHost;
  /** Cache key for the last rendered IndexedDB state + pending command IDs; see `reload`. */
  #shown: string | null = null;

  constructor(host: LibraryHost) {
    this.#host = host;
    const client = () => host.client;
    const onfail = (error: unknown) => {
      host.readFailed(error);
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
    this.page = new RemotePart(serverViews(client), onfail);
    this.#tagPart = new RemotePart(serverViews(client));
    this.#fetched = new RemoteTracks({
      tracks: async (ids) => libraryContents(await readEntities(client(), ids, "names")).tracks,
      ids: (request) => readTrackIds(client(), request),
    });
    this.saved =
      platform === "web"
        ? new SavedLibrary(this.#savedStorage(), (ids) => readEntities(client(), ids, "around"))
        : null;
    if (browser && "serviceWorker" in navigator) {
      // Re-publish allowed media paths whenever a new service worker takes control.
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (this.status === "ready") {
          this.#publishProfileMediaAccess();
        }
      });
    }
  }

  /**
   * Whether pages and dialogs ask the server for what they show rather than `contents`: in browsers,
   * as long as the server is there. The native apps have the library on the device.
   */
  get remote(): boolean {
    return platform === "web" && this.#host.online;
  }

  /** What browsers show offline: tracks that are saved, not those still waiting for it. */
  readonly #offline = $derived.by(() =>
    libraryContents(
      savedEntities(
        this.saved?.entities ?? [],
        (id) => !this.#host.offline.available || this.#host.offline.isSaved(id),
      ),
    ),
  );

  /** What to show where the server is not asked, or has not answered. */
  get contents(): LibraryContents {
    return this.saved && !this.remote ? this.#offline : this.#held;
  }

  /** What this device knows of tracks to save, or that are saved. */
  readonly keptContents: LibraryContents = $derived.by(() =>
    this.saved ? libraryContents(this.saved.entities) : this.#held,
  );

  get tracks(): Track[] {
    return this.contents.tracks;
  }

  get collections(): Collection[] {
    return this.contents.collections;
  }

  /** All tags, once `readTags` did. */
  get tags(): readonly TagView[] {
    return this.contentsOf("settings").tags;
  }

  /** Fetches tracks for playback while the library is not on this device. */
  get fetcher(): RemoteTracks | null {
    return this.remote ? this.#fetched : null;
  }

  /** What to show for a view: from the server where that has it, or else from this device. */
  contentsOf(view: LibraryView): LibraryContents {
    const part = view === "settings" ? this.#tagPart : this.page;
    return (this.remote && !part.failed && part.contentsOf(view)) || this.contents;
  }

  /** The entities that the open page shows and those on this device. */
  get #entities(): readonly PublicLibraryEntity[] {
    const shown = this.remote ? this.page.contents : null;
    return shown ? [...shown.entities, ...this.contents.entities] : this.contents.entities;
  }

  /** Populates initial SSR/route data while `status` is still `"idle"`. */
  seed(
    entities: readonly PublicLibraryEntity[],
    { part, revision }: { part?: LibraryPart | undefined; revision: number },
  ): void {
    if (this.status !== "idle") {
      return;
    }
    if (this.saved && !part) {
      // The page for offline use passes on what this device keeps.
      this.saved.entities = entities;
      return;
    }
    this.#held = libraryContents(entities, part);
    this.#revision = revision;
  }

  /** Takes up what a browser keeps, before the server is asked for anything. */
  async open(): Promise<void> {
    await this.saved?.load();
    this.status = "ready";
    this.#publishProfileMediaAccess();
  }

  /** Has tracks at hand that are to be saved, along with those that are. */
  async keepTracks(ids: readonly string[]): Promise<void> {
    await this.saved?.keep(ids);
    this.#publishProfileMediaAccess();
  }

  /**
   * Reads what is kept of saved tracks again if the library has changed since. Returns which tracks
   * the library still has, or null if nothing was read.
   */
  async refreshTracks(
    ids: readonly string[],
    { force = false }: { force?: boolean } = {},
  ): Promise<((id: string) => boolean) | null> {
    const user = this.#host.user;
    if (!this.saved || !user) {
      return (id) => this.#trackLookup.has(id);
    }
    const { state } = databaseFor(this.#host.client, user.id);
    const noted = await state.get("sync");
    const now = [release, noted?.revision, this.#host.activeProfile?.policyRevision].join(":");
    if (!force && noted?.savedAt === now) {
      return null;
    }
    const asked = new Set(ids);
    const left = await this.saved.refresh(ids);
    await state.update("sync", { savedAt: now });
    this.#publishProfileMediaAccess();
    return (id) => !asked.has(id) || left.has(id);
  }

  #savedStorage(): SavedLibraryStorage {
    const database = () => databaseFor(this.#host.client, this.#host.user!.id);
    return {
      read: async () => (await database().entities.toArray()).map(({ value }) => value),
      replace: async (records) => {
        const db = database();
        await db.transaction("rw", db.entities, async () => {
          await db.entities.clear();
          await db.entities.bulkPut([...records]);
        });
      },
    };
  }

  /** Loads a full library snapshot from the given source. */
  load(entities: readonly PublicLibraryEntity[], source: "network" | "cache"): void {
    this.source = source;
    this.#show(entities);
    this.#changed();
  }

  /** Resets library state on sign-out. */
  clear(): void {
    this.#held = NO_LIBRARY;
    this.jobs = [];
    this.status = "idle";
    this.#shown = null;
  }

  /** Transitions status to `"error"` unless a full library snapshot is already loaded. */
  fail(): void {
    if (this.status !== "ready") {
      this.status = "error";
    }
  }

  /** Reloads entities from IndexedDB with pending offline commands applied optimistically. */
  async reload(): Promise<void> {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    const db = databaseFor(this.#host.client, user.id);
    const [records, pending, state] = await db.transaction(
      "r",
      db.entities,
      db.commands,
      db.state,
      () =>
        Promise.all([
          // Only native apps keep the library to show it.
          this.saved ? [] : db.entities.toArray(),
          db.commands.orderBy("createdAt").toArray(),
          db.state.get("sync"),
        ]),
    );
    const shown = [state?.updatedAt, ...pending.map(({ commandId }) => commandId)].join();
    if (shown === this.#shown) {
      return;
    }
    const commands = readableCommands(pending);
    if (!this.saved) {
      this.#show(
        applyPendingCommands(
          records.map(({ value }) => value),
          commands,
        ),
      );
    }
    this.#shown = shown;
    this.page.edited(commands);
    this.#tagPart.edited(commands);
    const unsent = new Set<string>(pending.map(({ commandId }) => commandId));
    const sent = [...this.#unsent].some((commandId) => !unsent.has(commandId));
    this.#unsent = unsent;
    const revision = state?.revision ?? 0;
    if (sent || revision !== this.#revision) {
      this.#revision = revision;
      this.#changed();
    }
  }

  #show(entities: readonly PublicLibraryEntity[]): void {
    // Skip rebuilding if the exact same full entity array is already displayed.
    if (this.#held.extent !== "whole" || this.#held.entities !== entities) {
      this.#held = libraryContents(entities);
    }
    this.status = "ready";
    this.#publishProfileMediaAccess();
  }

  /** Has everything that is shown read from the server again. */
  askAgain(): void {
    this.#changed();
  }

  #changed(): void {
    if (this.saved) {
      this.#held = NO_LIBRARY;
    }
    this.#fetched.renew();
    this.version += 1;
  }

  /** Notifies the service worker of `/media/` paths accessible to the active profile. */
  #publishProfileMediaAccess(): void {
    if (!("serviceWorker" in navigator)) {
      return;
    }
    const urls = new Set<string>();
    const visit = (value: unknown) => {
      if (typeof value === "string") {
        try {
          const url = new URL(value, location.origin);
          if (url.origin === location.origin && url.pathname.startsWith("/media/")) {
            urls.add(url.pathname);
          }
        } catch {
          // Invalid metadata is rejected by the shared schema before reaching this point.
        }
      } else if (Array.isArray(value)) {
        for (const nested of value) {
          visit(nested);
        }
      } else if (value && typeof value === "object") {
        for (const nested of Object.values(value)) {
          visit(nested);
        }
      }
    };
    visit(this.keptContents.entities);
    navigator.serviceWorker.controller?.postMessage({
      type: "PROFILE_MEDIA_ACCESS",
      urls: [...urls],
    });
  }

  /** Browsers keep too little of the library to edit it offline. */
  #requireServer(): void {
    if (this.saved && !this.#host.online) {
      throw new LocalizedError(msg`You are offline. Connect to the internet to edit your library.`);
    }
  }

  /** Enqueues a library command for the signed-in user and triggers background sync. */
  async #command(command: unknown): Promise<boolean> {
    const user = this.#host.user;
    if (!user) {
      return false;
    }
    this.#requireServer();
    // Apply optimistically from the queue and sync asynchronously so dialogs close immediately.
    // Rejected commands are removed from the queue and cleared on the next reload.
    await enqueueLibraryCommand(this.#host.client, user.id, command);
    await this.reload();
    this.#host.syncInBackground();
    return true;
  }

  // Reading the library.

  readonly #trackLookup = $derived(new Map(this.tracks.map((track) => [track.id, track])));

  /** Returns the track with `id`, or null if absent from the library. */
  track(id: string): Track | null {
    return this.#trackLookup.get(id) ?? this.#fetched.track(id);
  }

  /** Whether the library has the track, which is assumed while it is not on this device. */
  has(id: string): boolean {
    return this.fetcher ? !this.#fetched.misses(id) : this.#trackLookup.has(id);
  }

  /** Has `track` return these tracks, if they are not on this device. */
  fetchTracks(ids: readonly string[]): void {
    const { fetcher } = this;
    if (fetcher && ids.length) {
      // What is missing shows as such, and is asked for again with the next change.
      void fetcher.fetchTracks(ids).catch(() => {});
    }
  }

  /** Lists the tracks that playing a collection plays. */
  tracksToPlay(collection: Collection): Promise<readonly { id: string }[]> {
    const tracks = this.playableTracks(collection);
    return tracks.length || !this.remote
      ? Promise.resolve(tracks)
      : this.trackIds({
          of: collection.kind,
          id: collection.id,
        });
  }

  /** Lists the tracks that playing something plays, from the server. */
  async trackIds(request: TrackIdsRequest): Promise<readonly { id: string }[]> {
    return (await this.#fetched.ids(request)).map((id) => ({
      id,
    }));
  }

  /** Reads a collection with all its tracks and what they name, for a dialog about it. */
  async collectionContents(id: string): Promise<LibraryContents> {
    if (!this.remote) {
      return this.contents;
    }
    const view = `collection:${id}` as const;
    const shown = this.page.contentsOf(view);
    if (shown) {
      return shown;
    }
    const { entities, part } = await serverViews(() => this.#host.client)(
      view,
      new AbortController().signal,
    );
    return libraryContents(entities, part);
  }

  /** Finds a collection by ID, on this device or else on the server. */
  async findCollection(kind: Collection["kind"], id: string): Promise<Collection | undefined> {
    const known = this.collectionById(kind, id);
    if (known || !this.remote) {
      return known;
    }
    const { collections } = await this.collectionContents(id);
    return collections.find((collection) => collection.id === id && collection.kind === kind);
  }

  /** Finds collections by name on the server; undefined where `collections` has all of them. */
  get finder(): ((kind: Collection["kind"], query: string) => Promise<Collection[]>) | undefined {
    if (!this.remote) {
      return undefined;
    }
    return async (kind, query) => {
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
        // Playlists come with all their entries.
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
        this.rememberArtists(
          found.map(({ id, title }) => ({
            artistId: id,
            artistName: title,
          })),
        );
      }
      return found;
    };
  }

  rememberArtists(credits: readonly { artistId: string; artistName: string }[]): void {
    for (const { artistId, artistName } of credits) {
      if (this.#artistNames.get(artistId) !== artistName) {
        this.#artistNames.set(artistId, artistName);
      }
    }
  }

  /** The names of all artists on this device, and of those that dialogs offered or show. */
  readonly artistNames: ReadonlyMap<string, string> = $derived(
    new Map([...this.#artistNames, ...this.artists().map(({ id, title }) => [id, title] as const)]),
  );

  /** Finds the artists that have one of these names, or an alias alike, with their credits. */
  async artistsNamed(names: readonly string[]): Promise<
    {
      id: string;
      title: string;
      aliases: readonly string[];
      credits: number;
    }[]
  > {
    if (this.remote) {
      const artists = await readArtistsNamed(this.#host.client, names);
      this.rememberArtists(
        artists.map(({ id, title }) => ({
          artistId: id,
          artistName: title,
        })),
      );
      return artists;
    }
    const wanted = new Set(names.map(artistNameKey));
    const counts = new Map<string, number>();
    for (const { credits } of [
      ...this.collections.filter(({ kind }) => kind === "album"),
      ...this.tracks,
    ]) {
      for (const id of new Set(credits?.map(({ artistId }) => artistId))) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return this.collections.flatMap(({ id, kind, title, aliases = [] }) =>
      kind === "artist" && [title, ...aliases].some((name) => wanted.has(artistNameKey(name)))
        ? [{ id, title, aliases, credits: counts.get(id) ?? 0 }]
        : [],
    );
  }

  /** Has `titleOf` know these entities. */
  async fetchTitles(ids: readonly string[]): Promise<void> {
    if (!this.remote || !ids.length) {
      return;
    }
    for (const entity of await readEntities(this.#host.client, ids, "names")) {
      this.#titles.set(
        entity.id,
        "title" in entity ? entity.title : "name" in entity ? entity.name : "",
      );
    }
  }

  /** The title or name of an entity, if known. */
  titleOf(id: string): string | undefined {
    return (
      this.collections.find((collection) => collection.id === id)?.title ??
      this.track(id)?.title ??
      this.tags.find((tag) => tag.id === id)?.name ??
      this.attachment(id)?.name ??
      this.#titles.get(id)
    );
  }

  /** Has all tags read, and read again when they change. Call it in an effect. */
  readTags(): void {
    this.#use(this.#tagPart, () => {
      this.#tagPart.open("settings");
    });
  }

  /** The same for `recentPlaylists`. */
  readRecentPlaylists(): void {
    this.#use(this.#recentPlaylists, () => {
      this.#recentPlaylists.open({
        kinds: ["playlist"],
        order: "recent",
      });
    });
  }

  readonly #usedAt = new Map<object, number>();

  #use(shown: { refresh(): void }, open: () => void): void {
    const { version, remote } = this;
    const used = this.#usedAt.get(shown);
    if (!remote || used === version) {
      return;
    }
    this.#usedAt.set(shown, version);
    untrack(() => {
      if (used === undefined) {
        open();
      } else {
        shown.refresh();
      }
    });
  }

  tracksFor(ids: readonly string[]): Track[] {
    return ids.flatMap((id) => {
      const track = this.#trackLookup.get(id);
      return track ? [track] : [];
    });
  }

  /** The tracks of an album, or those that credit an artist, among `contents`. */
  tracksForCollection(collection: Collection, { tracks }: LibraryContents): Track[] {
    return tracks.filter((track) =>
      collection.kind === "album"
        ? track.albumId === collection.id
        : track.primaryArtistId === collection.id ||
          track.credits?.some((credit) => credit.artistId === collection.id),
    );
  }

  /** Returns a collection's tracks when all of them are loaded, or an empty array for partial snapshots. */
  playableTracks(collection: Collection): Track[] {
    const contents = this.contentsOf(`collection:${collection.id}`);
    const byId =
      contents === this.contents
        ? null
        : new Map(contents.tracks.map((track) => [track.id, track]));
    const tracks = byId
      ? collection.trackIds.flatMap((id) => byId.get(id) ?? [])
      : this.tracksFor(collection.trackIds);
    const complete =
      contents.extent === "whole" ||
      (collection.trackCount !== undefined && tracks.length >= collection.trackCount);
    return complete ? tracks : [];
  }

  /** Returns direct album and track counts for each tag ID. */
  tagUsage(): Map<string, { albums: number; tracks: number }> {
    const contents = this.contentsOf("settings");
    const counted = partOf(contents)?.tagUsage;
    if (counted) {
      return new Map(Object.entries(counted));
    }
    const usage = new Map<string, { albums: number; tracks: number }>();
    const count = (tags: readonly { id: string }[] | undefined, kind: "albums" | "tracks") => {
      for (const { id } of tags ?? []) {
        const entry = usage.get(id) ?? { albums: 0, tracks: 0 };
        entry[kind] += 1;
        usage.set(id, entry);
      }
    };
    for (const collection of this.collections) {
      if (collection.kind === "album") {
        count(collection.tags, "albums");
      }
    }
    for (const track of this.tracks) {
      count(track.tags, "tracks");
    }
    return usage;
  }

  /** Finds the albums or artists to merge one into, those with the likest names first. */
  async mergeTargets(kind: "album" | "artist", id: string) {
    if (this.remote) {
      return (await readSimilar(this.#host.client, kind, id)).collections;
    }
    return this.collectionTargets(kind, id);
  }

  /**
   * Returns merge target candidates for an album or artist, sorted by name similarity; none where
   * `mergeTargets` and `finder` ask the server for them.
   */
  collectionTargets(kind: "album" | "artist", excludeId: string) {
    if (this.remote) {
      return [];
    }
    const subject = this.collectionById(kind, excludeId);
    const targets = this.collections
      .filter((collection) => collection.kind === kind && collection.id !== excludeId)
      .map((collection) => ({
        id: collection.id,
        title: collection.title,
        aliases: collection.aliases,
        sortName: collection.sortName,
        sortTitle: collection.sortTitle,
      }));
    return subject ? sortByNameSimilarity(subject, targets) : targets;
  }

  /** Whether an album or track credits the artist. Such an artist can be split but not deleted. */
  async isCredited(artistId: string): Promise<boolean> {
    const { collections, tracks } = await this.collectionContents(artistId);
    return [...collections, ...tracks].some(({ credits }) =>
      credits?.some((credit) => credit.artistId === artistId),
    );
  }

  collectionById(kind: Collection["kind"], id: string): Collection | undefined {
    const shown = this.remote ? this.page.contentsOf(`collection:${id}`) : null;
    return [shown, this.contents]
      .flatMap((contents) => contents?.collections ?? [])
      .find((collection) => collection.kind === kind && collection.id === id);
  }

  albums() {
    return this.#entities
      .filter((entity) => entity.entityType === "album")
      .map((album) => ({
        id: album.id,
        title: album.title,
      }));
  }

  artists() {
    return this.#entities
      .filter((entity) => entity.entityType === "artist")
      .map((artist) => ({
        id: artist.id,
        title: artist.name,
      }));
  }

  /** The playlists that changed last, once `readRecentPlaylists` did. */
  recentPlaylists(): Collection[] {
    const list = this.#recentPlaylists;
    const collections =
      this.remote && list.ready && !list.failed
        ? list.items.filter((item) => item !== undefined)
        : this.collections.filter((collection) => collection.kind === "playlist");
    return collections.toSorted((left, right) => {
      const updated = Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? "");
      return updated || left.title.localeCompare(right.title);
    });
  }

  collectionHasImages(id: string): boolean {
    const entity = this.#entities.find((candidate) => candidate.id === id);
    return (
      (entity?.entityType === "album" ||
        entity?.entityType === "artist" ||
        entity?.entityType === "playlist") &&
      entity.artwork !== null
    );
  }

  collectionImages(owner: ImageOwner) {
    return this.#ownedBy(owner.id)
      .filter(
        (entity): entity is PublicImage =>
          entity.entityType === "image" &&
          entity.owner.type === owner.type &&
          entity.owner.id === owner.id,
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  /** Finds the library image created from the given uploaded source file ID. */
  imageOfFile(sourceFileId: string) {
    const path = `/media/source/${sourceFileId}`;
    return [...this.#entities, ...this.#uploaded].find(
      (entity): entity is PublicImage =>
        // Native apps resolve media paths to full URLs, so match by suffix.
        entity.entityType === "image" && Boolean(entity.downloadPath?.endsWith(path)),
    );
  }

  attachment(id: string) {
    return this.#entities.find(
      (entity): entity is PublicAttachment =>
        entity.entityType === "attachment" && entity.id === id,
    );
  }

  /** Returns non-image attachments belonging to `albumId`, sorted by name. */
  albumAttachments(albumId: string) {
    return albumAttachments(this.#ownedBy(albumId), albumId);
  }

  /** The entities among which to look for what belongs to a collection. */
  #ownedBy(id: string): readonly PublicLibraryEntity[] {
    const shown = this.remote ? this.page.contentsOf(`collection:${id}`) : null;
    return (shown ?? this.contents).entities;
  }

  /** Has `imageOfFile` find the images of collections whose page is not open. */
  async lookForImages(ownerIds: readonly string[]): Promise<void> {
    if (this.remote) {
      this.#uploaded = await readEntities(this.#host.client, ownerIds, "contents");
    }
  }

  /** Downloads original or encoded files of tracks, images or collections to this device. */
  async saveMedia(ids: readonly string[], quality: MediaQuality) {
    const { client } = this.#host;
    const entities = this.remote ? await readEntities(client, ids, "contents") : this.#entities;
    return saveMedia(client, entities, ids, quality);
  }

  /** Downloads one stored file, such as a CUE sheet, by its media path. */
  saveMediaPath(path: string) {
    return saveMediaPath(this.#host.client, path);
  }

  /** Exports tracks or collections as a server-streamed ZIP archive. */
  exportArchive(ids: readonly string[], quality: MediaQuality) {
    return exportArchive(this.#host.client, ids, quality);
  }

  // Playlists.

  /** Creates a playlist initialized with `trackIds`. */
  async createPlaylist(title: string, trackIds: readonly string[] = []): Promise<string | null> {
    if (!title.trim()) {
      return null;
    }
    const playlistId = uuidV7();
    const created = await this.#command({
      type: "playlist.create",
      playlistId,
      title: title.trim(),
      trackIds: [...trackIds],
    });
    return created ? playlistId : null;
  }

  async renamePlaylist(id: string, title: string) {
    if (!title.trim()) {
      return;
    }
    await this.#command({
      type: "playlist.update",
      playlistId: id,
      patch: { title: title.trim() },
    });
  }

  async deletePlaylist(id: string) {
    await this.#command({
      type: "playlist.delete",
      playlistId: id,
    });
  }

  async addTrackToPlaylist(playlistId: string, trackId: string) {
    await this.addTracksToPlaylist(playlistId, [trackId]);
  }

  async addTracksToPlaylist(playlistId: string, trackIds: readonly string[]) {
    if (!trackIds.length) {
      return;
    }
    await this.#command({
      type: "playlist.tracks.add",
      playlistId,
      trackIds: [...trackIds],
    });
  }

  async removePlaylistEntry(playlistId: string, entryId: string) {
    requireSentEntries(entryId);
    await this.#command({
      type: "playlist.entries.remove",
      playlistId,
      entryIds: [entryId],
    });
  }

  async movePlaylistEntry(playlistId: string, entryId: string, direction: -1 | 1) {
    const playlist = this.#entities.find(
      (entity): entity is PublicPlaylist =>
        entity.entityType === "playlist" && entity.id === playlistId,
    );
    if (!playlist) {
      return;
    }
    const from = playlist.entries.findIndex(({ id }) => id === entryId);
    const anchorId = playlist.entries[from + direction]?.id;
    if (from < 0 || !anchorId) {
      return;
    }
    await this.reorderPlaylistEntry(
      playlistId,
      entryId,
      direction < 0 ? { beforeId: anchorId } : { afterId: anchorId },
    );
  }

  async reorderPlaylistEntry(
    playlistId: string,
    entryId: string,
    position: { beforeId: string } | { afterId: string },
  ) {
    requireSentEntries(entryId, ...Object.values(position));
    await this.#command({
      type: "playlist.entries.reorder",
      playlistId,
      entryId,
      ...position,
    });
  }

  // Tracks, albums and artists.

  /** Creates a new artist with `name` (used by inline combobox creation in editors). */
  async createArtist(name: string): Promise<string | null> {
    if (!name.trim()) {
      return null;
    }
    const artistId = uuidV7();
    const created = await this.#command({
      type: "artist.create",
      artistId,
      name: name.trim(),
      aliases: [],
    });
    this.rememberArtists([
      {
        artistId,
        artistName: name.trim(),
      },
    ]);
    return created ? artistId : null;
  }

  /** Creates a new album with `title` and the given credits. */
  async createAlbum(title: string, credits: readonly unknown[]): Promise<string | null> {
    if (!title.trim()) {
      return null;
    }
    const albumId = uuidV7();
    const created = await this.#command({
      type: "album.create",
      albumId,
      title: title.trim(),
      credits,
      releaseDate: null,
      discs: [],
    });
    return created ? albumId : null;
  }

  async updateTrack(trackId: string, patch: Record<string, unknown>) {
    await this.#command({
      type: "track.update",
      trackId,
      patch,
    });
  }

  async deleteTrack(trackId: string) {
    await this.#command({
      type: "track.delete",
      trackId,
    });
  }

  async editCollection(kind: "album" | "artist", id: string, patch: Record<string, unknown>) {
    await this.#command(
      kind === "album"
        ? {
            type: "album.update",
            albumId: id,
            patch,
          }
        : {
            type: "artist.update",
            artistId: id,
            patch,
          },
    );
  }

  async mergeAlbums(sourceId: string, targetId: string): Promise<void> {
    if (sourceId === targetId) {
      return;
    }
    await this.#command({
      type: "album.merge",
      sourceAlbumId: sourceId,
      targetAlbumId: targetId,
    });
  }

  async moveAlbumTagsToTracks(albumId: string, tagIds: string[]): Promise<void> {
    if (tagIds.length === 0) {
      return;
    }
    await this.#command({
      type: "album.tags.moveToTracks",
      albumId,
      tagIds,
    });
  }

  async deleteCollection(kind: "album" | "artist", id: string) {
    await this.#command(
      kind === "album"
        ? {
            type: "album.delete",
            albumId: id,
          }
        : {
            type: "artist.delete",
            artistId: id,
          },
    );
  }

  // Tags.

  /**
   * Resolves tag names to tag IDs in order, enqueuing `tag.create` commands for any names that do
   * not yet exist so edit dialogs can create tags inline.
   */
  async resolveTagIds(names: readonly string[]): Promise<string[]> {
    this.#requireServer();
    const user = this.#host.user;
    if (!user) {
      return [];
    }
    const known: TagView[] = [...this.tags];
    if (this.remote) {
      // An edit must not add a tag that there is already.
      const { entities } = await serverViews(() => this.#host.client)(
        "settings",
        new AbortController().signal,
      );
      known.push(...libraryContents(entities).tags);
    }
    const byName = new Map(known.map((tag) => [tagNameKey(tag.name), tag.id]));
    const ids: string[] = [];
    for (const name of names) {
      const trimmed = name.trim();
      const nameKey = tagNameKey(trimmed);
      if (!nameKey) {
        continue;
      }
      let id = byName.get(nameKey);
      if (!id) {
        id = uuidV7();
        await enqueueLibraryCommand(this.#host.client, user.id, {
          type: "tag.create",
          tagId: id,
          name: trimmed,
        });
        byName.set(nameKey, id);
      }
      if (!ids.includes(id)) {
        ids.push(id);
      }
    }
    return ids;
  }

  async renameTag(tagId: string, name: string) {
    if (!name.trim()) {
      return;
    }
    await this.#command({
      type: "tag.update",
      tagId,
      patch: { name: name.trim() },
    });
  }

  async deleteTag(tagId: string) {
    await this.#command({
      type: "tag.delete",
      tagId,
    });
  }

  // Images.

  async renameImage(imageId: string, name: string) {
    if (!name.trim()) {
      return;
    }
    await this.#command({
      type: "image.update",
      imageId,
      patch: { name: name.trim() },
    });
  }

  async replaceImageRole(
    owner: ImageOwner,
    role: "artwork" | "heroBackground",
    imageId: string | null,
  ) {
    await this.#command({
      type: "image.role.replace",
      owner,
      role,
      imageId,
    });
  }

  async deleteImage(imageId: string) {
    await this.#command({
      type: "image.delete",
      imageId,
    });
  }

  async clearCollectionImages(id: string) {
    const entity = this.#entities.find((candidate) => candidate.id === id);
    if (
      entity?.entityType !== "album" &&
      entity?.entityType !== "artist" &&
      entity?.entityType !== "playlist"
    ) {
      return;
    }
    await this.#command({
      type: "artwork.clear",
      owner: {
        type: entity.entityType,
        id: entity.id,
      },
    });
  }

  // Attachments.

  async renameAttachment(attachmentId: string, name: string) {
    if (!name.trim()) {
      return;
    }
    await this.#command({
      type: "attachment.update",
      attachmentId,
      patch: { name: name.trim() },
    });
  }

  async moveAttachment(attachmentId: string, albumId: string) {
    await this.#command({
      type: "attachment.move",
      attachmentId,
      albumId,
    });
  }

  async deleteAttachment(attachmentId: string) {
    await this.#command({
      type: "attachment.delete",
      attachmentId,
    });
  }
}

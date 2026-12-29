import { browser, version as release } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Collection, Job, TagView, Track } from "@streamist/client";
import {
  albumAttachments,
  tagNameKey,
  type MediaQuality,
  type PublicAttachment,
  type PublicImage,
  type PublicLibraryEntity,
  type User,
} from "@streamist/core/library";
import type { LibraryPart, LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import { SvelteMap } from "svelte/reactivity";

import { enqueueLibraryCommand, givePendingEdits, readEntities, uuidV7 } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import { DeviceLibrary } from "#lib/library/device-library.svelte.ts";
import {
  NO_LIBRARY,
  libraryContents,
  partOf,
  type LibraryContents,
  type WholeContents,
} from "#lib/library/library-contents.ts";
import { collectionsOf } from "#lib/library/library-query.ts";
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
} from "#lib/library/library-reader.ts";
import { isPendingEntry, readableCommands } from "#lib/library/pending-commands.ts";
import type { RemoteTracks } from "#lib/library/remote-tracks.svelte.ts";
import { ServerLibrary } from "#lib/library/server-library.svelte.ts";
import type { Answer } from "#lib/loading/answer.svelte.ts";
import { Answers, Asked, type Kept } from "#lib/loading/answers.svelte.ts";
import { shown } from "#lib/loading/load.ts";
import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";
import { exportArchive, saveMedia, saveMediaPath } from "#lib/offline/media-download.ts";
import { savedEntities } from "#lib/offline/saved-entities.ts";
import { SavedLibrary, type SavedLibraryStorage } from "#lib/offline/saved-library.svelte.ts";
import type { ImportState } from "#lib/upload/import-state.svelte.ts";
import { platform } from "#platform/client";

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

/** Refuses to edit what was deleted since it was shown. */
function present<T>(entity: T | undefined): T {
  if (!entity) {
    throw new LocalizedError(msg`The requested item was not found.`);
  }
  return entity;
}

/**
 * The active profile's library as the app sees it. Pages, dialogs and the player ask it, and it has
 * the server or this device answer. It also takes edits, and follows the library as it changes.
 *
 * In native apps the host takes the place of the server: it has the whole library, online and offline.
 * Browsers that are offline show what they saved.
 */
export class LibraryState {
  /** Import job summaries (tracked separately from library entities). */
  jobs = $state<Job[]>([]);
  /** Whether what this device has of the library is loaded. */
  status = $state<"idle" | "loading" | "ready" | "error">("idle");

  /** Answers in native apps, and in browsers that are online. */
  readonly #server: ServerLibrary;
  /** What is kept about tracks that are saved offline. */
  readonly saved: SavedLibrary;

  /** Answers in browsers that are offline. */
  readonly #device: DeviceLibrary;
  /** Names of artists that dialogs offered or show, by ID. */
  readonly #artistNames = new SvelteMap<string, string>();
  /** Commands that wait to be sent, as of the last `reload`. */
  #unsent: ReadonlySet<string> = new Set();
  #revision = 0;
  /** The edits that the host of a native app was last given, and at which revision. */
  #given: string | null = null;
  #giving: Promise<"changed" | "same" | null> = Promise.resolve(null);

  /** Answers about the library that others keep. */
  readonly #followers = new Set<Pick<Answer<unknown>, "outdate">>();
  readonly #targets = new Answers(
    ({ kind, id }: { kind: "album" | "artist"; id: string }) =>
      new OneAnswer(() => this.#reader.mergeTargets(kind, id), {
        followed: true,
      }),
  );
  readonly #played = new Answers(
    (request: PlayedRequest) =>
      new OneAnswer(() => this.trackIds(request), {
        followed: true,
      }),
  );

  readonly #host: LibraryHost;
  /** Cache key for the last rendered IndexedDB state + pending command IDs; see `reload`. */
  #shown: string | null = null;

  /** What this device knows of tracks to save, or that are saved. */
  readonly keptContents: LibraryContents = $derived.by(() => libraryContents(this.saved.entities));

  constructor(host: LibraryHost) {
    this.#host = host;
    this.#server = new ServerLibrary({
      get client() {
        return host.client;
      },
      onfail: (error) => {
        host.readFailed(error);
      },
      onartists: (artists) => {
        this.rememberArtists(
          artists.map(({ id, title }) => ({
            artistId: id,
            artistName: title,
          })),
        );
      },
    });
    this.saved = new SavedLibrary(this.#savedStorage(), (ids) =>
      readEntities(host.client, ids, "around"),
    );
    this.#device = new DeviceLibrary(() => this.#offline);
    if (browser && "serviceWorker" in navigator) {
      // Re-publish allowed media paths whenever a new service worker takes control.
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (this.status === "ready") {
          this.#publishProfileMediaAccess();
        }
      });
    }
  }

  /** The revision of the library that pages show, or are about to. */
  get revision(): number {
    return this.#revision;
  }

  /** Whether the server answers, or the host in native apps, which is always there. */
  get remote(): boolean {
    return platform !== "web" || this.#host.online;
  }

  get #reader(): LibraryReader {
    return this.remote ? this.#server : this.#device;
  }

  /** What browsers show offline: tracks that are saved, not those still waiting for it. */
  readonly #offline = $derived.by(() =>
    libraryContents(
      savedEntities(
        this.saved.entities,
        (id) => !this.#host.offline.available || this.#host.offline.isSaved(id),
      ),
    ),
  );

  /** Has `answer` told when the library is known to have changed, until the returned function is called. */
  follow(answer: Pick<Answer<unknown>, "outdate">): () => void {
    this.#followers.add(answer);
    return () => {
      this.#followers.delete(answer);
    };
  }

  #changed(): void {
    this.#server.changed();
    this.#targets.outdate();
    this.#played.outdate();
    for (const answer of this.#followers) {
      answer.outdate();
    }
  }

  /** Populates initial SSR/route data while `status` is still `"idle"`. */
  seed(
    entities: readonly PublicLibraryEntity[],
    { part, revision }: { part?: LibraryPart | undefined; revision: number },
  ): void {
    if (this.status !== "idle") {
      return;
    }
    if (!part) {
      // The page for offline use passes on what this device keeps.
      this.saved.entities = entities;
      return;
    }
    this.#server.prime(entities, part, revision);
    this.#revision = revision;
  }

  /** Takes up what this device keeps, before the server is asked for anything. */
  async open(): Promise<void> {
    await this.saved.load();
    this.status = "ready";
    this.#publishProfileMediaAccess();
  }

  /** Has tracks at hand that are to be saved, along with those that are. */
  async keepTracks(ids: readonly string[]): Promise<void> {
    await this.saved.keep(ids);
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
    if (!user) {
      return null;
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

  /** Resets library state on sign-out. */
  clear(): void {
    this.jobs = [];
    this.status = "idle";
    this.#shown = null;
    this.#given = null;
  }

  /** Transitions status to `"error"` unless `open` succeeded. */
  fail(): void {
    if (this.status !== "ready") {
      this.status = "error";
    }
  }

  /** Shows edits that wait to be sent, and has pages ask again once the library changed. */
  async reload(): Promise<void> {
    const user = this.#host.user;
    if (!user) {
      return;
    }
    const db = databaseFor(this.#host.client, user.id);
    const [pending, state] = await db.transaction("r", db.commands, db.state, () =>
      Promise.all([db.commands.orderBy("createdAt").toArray(), db.state.get("sync")]),
    );
    const now = [state?.updatedAt, ...pending.map(({ commandId }) => commandId)].join();
    // The host shows edits only once it has a copy of the library.
    if (now === this.#shown && (platform === "web" || this.#given !== null)) {
      return;
    }
    this.#shown = now;
    const commands = readableCommands(pending);
    const given = await this.#givePending(commands, state?.revision ?? 0);
    this.#server.edited(given ? [] : commands);
    const unsent = new Set<string>(pending.map(({ commandId }) => commandId));
    const sent = [...this.#unsent].some((commandId) => !unsent.has(commandId));
    this.#unsent = unsent;
    const revision = state?.revision ?? 0;
    if (sent || given === "changed" || revision !== this.#revision) {
      this.#revision = revision;
      this.#changed();
    }
  }

  /**
   * Has the host of a native app show what edits that wait to be sent make of the library, also in
   * lists and to searches. Otherwise only the open page shows them. Returns whether the host does.
   */
  #givePending(
    commands: readonly LibraryCommandEnvelope[],
    revision: number,
  ): Promise<"changed" | "same" | null> {
    // One after the other, so that the last ones stay.
    this.#giving = this.#giving
      .catch(() => {})
      .then(async () => {
        if (platform === "web") {
          return null;
        }
        const now = commands.length
          ? [revision, ...commands.map(({ commandId }) => commandId)].join()
          : "";
        if (now === this.#given) {
          return "same";
        }
        try {
          if (await givePendingEdits(this.#host.client, commands)) {
            this.#given = now;
            return "changed";
          }
        } catch (error) {
          console.error("The edits that wait to be sent are not shown in lists", error);
        }
        return null;
      });
    return this.#giving;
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
    if (platform === "web" && !this.#host.online) {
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

  /** What a page shows of the library; `useView` and the like take it while a component is there. */
  view(view: LibraryView): KeptView {
    return this.#reader.view(view);
  }

  trackList(subject: TrackSubject): KeptList<Track> {
    return this.#reader.tracks(subject);
  }

  collectionList(subject: CollectionSubject): KeptList<Collection> {
    return this.#reader.collections(subject);
  }

  /** How much the library has, as far as any page told. */
  get counts(): LibraryCounts | null {
    return this.#reader.counts;
  }

  /** Has pages read what they show again, although the library is not known to have changed. */
  readAgain(): void {
    this.#changed();
  }

  /** What is known of a view, for what is not a page of it. */
  #known(view: LibraryView): LibraryContents {
    return shown(this.view(view).state) ?? NO_LIBRARY;
  }

  /** For the player: all tracks, unless they are not on this device; `fetcher` gets them then. */
  get tracks(): Track[] {
    return this.remote ? [] : this.#offline.tracks;
  }

  /** Fetches tracks for playback while the library is not on this device. */
  get fetcher(): RemoteTracks | null {
    return this.remote ? this.#server.fetcher : null;
  }

  /** Returns the track with `id`, or null if it is not at hand. */
  track(id: string): Track | null {
    // What was fetched plays on after the connection is lost.
    return this.#reader.track(id) ?? this.#server.track(id);
  }

  has(id: string): boolean {
    return this.#reader.has(id);
  }

  /** Has `track` return these tracks, if they are not on this device. Resolves even if it cannot. */
  async fetchTracks(ids: readonly string[]): Promise<void> {
    const { fetcher } = this;
    if (fetcher && ids.length) {
      // What is missing shows as such, and is asked for again with the next change.
      await fetcher.fetchTracks(ids).catch(() => {});
    }
  }

  /** Lists the tracks that playing something plays, in order. */
  trackIds(request: PlayedRequest): Promise<readonly { id: string }[]> {
    return this.#reader.trackIds(request);
  }

  /** Lists the tracks that playing a collection plays. */
  tracksToPlay({ kind, id }: Collection): Promise<readonly { id: string }[]> {
    return this.trackIds({
      of: kind,
      id,
    });
  }

  /** The same, for a component to show. */
  playedTracks({ kind, id }: Collection): Kept<readonly { id: string }[]> {
    return new Asked(this.#played, {
      of: kind,
      id,
    });
  }

  /** Whether playing a collection plays anything. */
  isPlayable({ trackCount, trackIds }: Collection): boolean {
    return this.remote
      ? (trackCount ?? trackIds.length) > 0
      : trackIds.some((id) => this.#device.has(id));
  }

  /** Reads a collection with all its tracks and what they name, for a dialog about it. */
  collectionContents(id: string): Promise<WholeContents> {
    return this.view(`collection:${id}`).whole();
  }

  async #entityNow(id: string): Promise<LibraryContents> {
    // The host of a native app answers with edits that wait to be sent; the server has to get them.
    if (platform === "web" && this.#unsent.size > 0) {
      await this.#host.sync().catch(() => {});
    }
    return this.#reader.entityContents(id);
  }

  /** Reads an album, artist or playlist as it is now, before it is edited. */
  async latestCollection({ id }: Collection): Promise<Collection> {
    const { collections } = await this.#entityNow(id);
    return present(collections.find((collection) => collection.id === id));
  }

  /** Reads a track as it is now, before it is edited. */
  async latestTrack({ id }: Track): Promise<Track> {
    const { tracks } = await this.#entityNow(id);
    return present(tracks.find((track) => track.id === id));
  }

  collectionById(kind: Collection["kind"], id: string): Collection | undefined {
    return this.#known(`collection:${id}`).collections.find(
      (collection) => collection.kind === kind && collection.id === id,
    );
  }

  /** Finds a collection by ID, whether or not it is at hand. */
  async findCollection(kind: Collection["kind"], id: string): Promise<Collection | undefined> {
    const known = this.collectionById(kind, id);
    if (known) {
      return known;
    }
    const { collections } = await this.collectionContents(id);
    return collections.find((collection) => collection.id === id && collection.kind === kind);
  }

  /** Finds collections by name; undefined where `collections` has all of them. */
  get finder(): LibraryReader["finder"] {
    return this.#reader.finder;
  }

  /** A collection as anything shows it, for while its own page is on its way. */
  glimpse(id: string): Collection | undefined {
    return this.#reader.glimpse(id);
  }

  /** All tags, as far as something has shown them. */
  get tags(): readonly TagView[] {
    return this.#known("settings").tags;
  }

  /** Returns direct album and track counts for each tag ID. */
  tagUsage(): Map<string, { albums: number; tracks: number }> {
    const contents = this.#known("settings");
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
    for (const album of collectionsOf(contents, "album")) {
      count(album.tags, "albums");
    }
    for (const track of contents.tracks) {
      count(track.tags, "tracks");
    }
    return usage;
  }

  /** Finds the albums or artists to merge one into, those with the likest names first. */
  mergeTargets(kind: "album" | "artist", id: string): Kept<readonly MergeTarget[]> {
    return new Asked(this.#targets, {
      kind,
      id,
    });
  }

  /** The same at once, but none where `finder` is there to look for them. */
  collectionTargets(kind: "album" | "artist", id: string): readonly Collection[] {
    return this.remote ? [] : this.#device.likest(kind, id);
  }

  /** The tracks of an album, or those that credit an artist, among `contents`. */
  tracksForCollection(collection: Collection, { tracks }: WholeContents): Track[] {
    return tracks.filter((track) =>
      collection.kind === "album"
        ? track.albumId === collection.id
        : track.primaryArtistId === collection.id ||
          track.credits?.some((credit) => credit.artistId === collection.id),
    );
  }

  /** Whether an album or track credits the artist. Such an artist can be split but not deleted. */
  async isCredited(artistId: string): Promise<boolean> {
    const { collections, tracks } = await this.collectionContents(artistId);
    return [...collections, ...tracks].some(({ credits }) =>
      credits?.some((credit) => credit.artistId === artistId),
    );
  }

  /** Finds the artists that have one of these names, or an alias alike, with their credits. */
  artistsNamed(names: readonly string[]): Promise<readonly NamedArtist[]> {
    return this.#reader.artistsNamed(names);
  }

  rememberArtists(credits: readonly { artistId: string; artistName: string }[]): void {
    for (const { artistId, artistName } of credits) {
      if (this.#artistNames.get(artistId) !== artistName) {
        this.#artistNames.set(artistId, artistName);
      }
    }
  }

  /** The names of the artists at hand, and of those that dialogs offered or show. */
  readonly artistNames: ReadonlyMap<string, string> = $derived.by(
    () =>
      new Map([
        ...this.#artistNames,
        ...[...this.#reader.entities.values()].flatMap((entity) =>
          entity.entityType === "artist" ? [[entity.id, entity.name] as const] : [],
        ),
      ]),
  );

  /** Has `titleOf` know these entities. */
  async fetchTitles(ids: readonly string[]): Promise<void> {
    if (this.remote && ids.length) {
      await this.#server.askNames(ids);
    }
  }

  /** The title or name of an entity, if known. */
  titleOf(id: string): string | undefined {
    const entity = this.#reader.entities.get(id);
    return (
      this.#reader.glimpse(id)?.title ??
      this.track(id)?.title ??
      this.tags.find((tag) => tag.id === id)?.name ??
      (entity && ("title" in entity ? entity.title : "name" in entity ? entity.name : undefined))
    );
  }

  // Images, attachments and files.

  collectionImages(owner: ImageOwner) {
    return this.#known(`collection:${owner.id}`)
      .entities.filter(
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
    return [...this.#reader.entities.values()].find(
      (entity): entity is PublicImage =>
        // Native apps resolve media paths to full URLs, so match by suffix.
        entity.entityType === "image" && Boolean(entity.downloadPath?.endsWith(path)),
    );
  }

  /** Has `imageOfFile` find the images of collections whose page is not open. */
  async lookForImages(ownerIds: readonly string[]): Promise<void> {
    if (this.remote) {
      await this.#server.askImages(ownerIds);
    }
  }

  attachment(id: string): PublicAttachment | undefined {
    const entity = this.#reader.entities.get(id);
    return entity?.entityType === "attachment" ? entity : undefined;
  }

  /** Returns non-image attachments belonging to `albumId`, sorted by name. */
  albumAttachments(albumId: string) {
    return albumAttachments(this.#known(`collection:${albumId}`).entities, albumId);
  }

  /** Downloads original or encoded files of tracks, images or collections to this device. */
  async saveMedia(ids: readonly string[], quality: MediaQuality) {
    return saveMedia(this.#host.client, await this.#reader.downloadEntities(ids), ids, quality);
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
    const playlist = this.#reader.entities.get(playlistId);
    if (playlist?.entityType !== "playlist") {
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
    // Those that wait to be created, and all others: an edit must not add a tag that there is already.
    const known = [...this.tags, ...(await this.view("settings").whole()).tags];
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

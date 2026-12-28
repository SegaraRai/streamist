import { browser } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Collection, Job, TagView, Track } from "@streamist/client";
import {
  albumAttachments,
  tagNameKey,
  type MediaQuality,
  type PublicAttachment,
  type PublicImage,
  type PublicLibraryEntity,
  type PublicPlaylist,
  type User,
} from "@streamist/core/library";
import type { LibraryPart } from "@streamist/core/library-part";
import { sortByNameSimilarity } from "@streamist/core/text";

import { enqueueLibraryCommand, uuidV7 } from "#lib/api.ts";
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
import { databaseFor } from "#lib/offline/db.ts";
import { exportArchive, saveMedia, saveMediaPath } from "#lib/offline/media-download.ts";
import type { ImportState } from "#lib/upload/import-state.svelte.ts";
import { platform } from "#platform/client";

/** The API sends pages libraries of up to this many entities whole. */
const WHOLE_LIBRARY_ENTITIES = 300;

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
  readonly imports: Pick<ImportState, "uploading" | "commit" | "handOver" | "convertsLocally">;
  sync(): Promise<void>;
  /** Flushes queued commands and pulls server updates, surfacing errors in app state. */
  syncInBackground(): void;
  refreshMediaReadiness(): Promise<boolean>;
}

/**
 * Reactive state and command API for the active profile's library. Seeded identically during SSR
 * and hydration, then backed by the local IndexedDB cache and kept in sync with the server.
 */
export class LibraryState {
  /** Current library snapshot read by pages and dialogs; replaced atomically on updates. */
  contents = $state.raw<LibraryContents>(NO_LIBRARY);
  /** Import job summaries (tracked separately from library entities). */
  jobs = $state<Job[]>([]);
  /** Load status of the full local library; `contents` may hold an SSR slice earlier. */
  status = $state<"idle" | "loading" | "ready" | "error">("idle");
  source = $state<"network" | "cache">("network");

  /** Lists of pages, kept so that returning to one shows it where it was left. */
  readonly trackList: RemoteList<Track>;
  readonly foundTracks: RemoteList<Track>;
  readonly foundCollections: RemoteList<Collection>;

  readonly #host: LibraryHost;
  /** Cache key for the last rendered IndexedDB state + pending command IDs; see `reload`. */
  #shown: string | null = null;

  constructor(host: LibraryHost) {
    this.#host = host;
    const tracks = serverStretches(
      () => host.client,
      (contents) => contents.tracks,
    );
    this.trackList = new RemoteList(tracks);
    this.foundTracks = new RemoteList(tracks);
    this.foundCollections = new RemoteList(
      serverStretches(
        () => host.client,
        (contents) => contents.collections,
      ),
    );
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
   * Whether pages read lists from the server, a stretch at a time, rather than from `contents`: for
   * libraries that a page does not get whole, as long as the server is there. The native apps have
   * the library on the device.
   */
  get listsRemotely(): boolean {
    const { extent, entities } = this.contents;
    return (
      platform === "web" &&
      this.#host.online &&
      (extent !== "whole" || entities.length > WHOLE_LIBRARY_ENTITIES)
    );
  }

  get tracks(): Track[] {
    return this.contents.tracks;
  }

  get collections(): Collection[] {
    return this.contents.collections;
  }

  get tags(): readonly TagView[] {
    return this.contents.tags;
  }

  get #entities(): readonly PublicLibraryEntity[] {
    return this.contents.entities;
  }

  /** Populates initial SSR/route data while `status` is still `"idle"`. */
  seed(entities: readonly PublicLibraryEntity[], part?: LibraryPart): void {
    if (this.status === "idle") {
      this.contents = libraryContents(entities, part);
    }
  }

  /** Loads a full library snapshot from the given source. */
  load(entities: readonly PublicLibraryEntity[], source: "network" | "cache"): void {
    this.source = source;
    this.#show(entities);
  }

  /** Resets library state on sign-out. */
  clear(): void {
    this.contents = NO_LIBRARY;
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
          db.entities.toArray(),
          db.commands.orderBy("createdAt").toArray(),
          db.state.get("sync"),
        ]),
    );
    const shown = [state?.updatedAt, ...pending.map(({ commandId }) => commandId)].join();
    if (shown === this.#shown) {
      return;
    }
    const entities = applyPendingCommands(
      records.map(({ value }) => value),
      readableCommands(pending),
    );
    this.#show(entities);
    this.#shown = shown;
  }

  #show(entities: readonly PublicLibraryEntity[]): void {
    // Skip rebuilding if the exact same full entity array is already displayed.
    if (this.contents.extent !== "whole" || this.contents.entities !== entities) {
      this.contents = libraryContents(entities);
    }
    this.status = "ready";
    this.#publishProfileMediaAccess();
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
    visit(this.#entities);
    navigator.serviceWorker.controller?.postMessage({
      type: "PROFILE_MEDIA_ACCESS",
      urls: [...urls],
    });
  }

  /** Enqueues a library command for the signed-in user and triggers background sync. */
  async #command(command: unknown): Promise<boolean> {
    const user = this.#host.user;
    if (!user) {
      return false;
    }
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
    return this.#trackLookup.get(id) ?? null;
  }

  has(id: string): boolean {
    return this.#trackLookup.has(id);
  }

  tracksFor(ids: readonly string[]): Track[] {
    return ids.flatMap((id) => {
      const track = this.#trackLookup.get(id);
      return track ? [track] : [];
    });
  }

  tracksForCollection(collection: Collection): Track[] {
    if (collection.kind === "album") {
      return this.tracksFor(collection.trackIds);
    }
    return this.tracks.filter(
      (track) =>
        track.primaryArtistId === collection.id ||
        track.credits?.some((credit) => credit.artistId === collection.id),
    );
  }

  /** Returns a collection's tracks when all of them are loaded, or an empty array for partial snapshots. */
  playableTracks(collection: Collection): Track[] {
    const tracks = this.tracksFor(collection.trackIds);
    const complete =
      this.contents.extent === "whole" ||
      (collection.trackCount !== undefined && tracks.length >= collection.trackCount);
    return complete ? tracks : [];
  }

  /** Returns direct album and track counts for each tag ID. */
  tagUsage(): Map<string, { albums: number; tracks: number }> {
    const counted = partOf(this.contents)?.tagUsage;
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

  /** Returns merge target candidates for an album or artist, sorted by name similarity. */
  collectionTargets(kind: "album" | "artist", excludeId: string) {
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
  isCredited(artistId: string): boolean {
    return [...this.collections, ...this.tracks].some(({ credits }) =>
      credits?.some((credit) => credit.artistId === artistId),
    );
  }

  collectionById(kind: "album" | "artist", id: string) {
    return this.collections.find((collection) => collection.kind === kind && collection.id === id);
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

  playlists() {
    return this.#entities.filter((entity) => entity.entityType === "playlist");
  }

  recentPlaylists(limit = 5) {
    return this.#recent(
      this.collections.filter((collection) => collection.kind === "playlist"),
      limit,
    );
  }

  #recent(collections: Collection[], limit: number) {
    return collections
      .toSorted((left, right) => {
        const updated = Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? "");
        return updated || left.title.localeCompare(right.title);
      })
      .slice(0, limit)
      .map((collection) => ({
        id: collection.id,
        title: collection.title,
      }));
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
    return this.#entities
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
    return this.#entities.find(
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
    return albumAttachments(this.#entities, albumId);
  }

  /** Downloads original or encoded files of tracks, images or collections to this device. */
  saveMedia(ids: readonly string[], quality: MediaQuality) {
    return saveMedia(this.#host.client, this.#entities, ids, quality);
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

  async editCollection(id: string, patch: Record<string, unknown>) {
    const entity = this.#entities.find(
      (candidate) =>
        candidate.id === id &&
        (candidate.entityType === "album" || candidate.entityType === "artist"),
    );
    if (!entity) {
      return;
    }
    await this.#command(
      entity.entityType === "album"
        ? { type: "album.update", albumId: entity.id, patch }
        : { type: "artist.update", artistId: entity.id, patch },
    );
  }

  async mergeAlbums(sourceId: string, targetId: string): Promise<void> {
    if (sourceId === targetId) {
      return;
    }
    await this.#command({ type: "album.merge", sourceAlbumId: sourceId, targetAlbumId: targetId });
  }

  async moveAlbumTagsToTracks(albumId: string, tagIds: string[]): Promise<void> {
    if (tagIds.length === 0) {
      return;
    }
    await this.#command({ type: "album.tags.moveToTracks", albumId, tagIds });
  }

  async deleteCollection(kind: "album" | "artist", id: string) {
    await this.#command(
      kind === "album"
        ? { type: "album.delete", albumId: id }
        : { type: "artist.delete", artistId: id },
    );
  }

  // Tags.

  /**
   * Resolves tag names to tag IDs in order, enqueuing `tag.create` commands for any names that do
   * not yet exist so edit dialogs can create tags inline.
   */
  async resolveTagIds(names: readonly string[]): Promise<string[]> {
    const user = this.#host.user;
    if (!user) {
      return [];
    }
    const byName = new Map(this.tags.map((tag) => [tagNameKey(tag.name), tag.id]));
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

import { browser } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Collection, Job, TagView, Track } from "@streamist/client";
import { companionFileLimit } from "@streamist/core/ingest";
import {
  type MediaQuality,
  type PublicLibraryEntity,
  type User,
  albumAttachments,
  tagNameKey,
} from "@streamist/core/library";
import type { LibraryPart } from "@streamist/core/library-part";
import { uploadKind } from "@streamist/core/media";
import { sortByNameSimilarity } from "@streamist/core/text";

import { enqueueLibraryCommand, getJob, uuidV7 } from "#lib/api.ts";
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
import { databaseFor } from "#lib/offline/db.ts";
import { exportArchive, saveMedia, saveMediaPath } from "#lib/offline/media-download.ts";
import type { ImportState } from "#lib/upload/import-state.svelte.ts";
import { uploadFile, type UploadProgress } from "#lib/upload/upload.ts";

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

/** What the library needs from the app it belongs to. */
export interface LibraryHost {
  readonly client: ClientContext;
  readonly user: User | null;
  readonly imports: Pick<ImportState, "uploading" | "commit" | "handOver" | "convertsLocally">;
  sync(): Promise<void>;
  /** Sends queued changes and takes over the server's, telling the user if that fails. */
  syncInBackground(): void;
  refreshMediaReadiness(): Promise<boolean>;
}

/**
 * The signed-in profile's library: what the pages show, and the commands that change it. The
 * server and the browser start it from the same data, that of the page; the browser then takes
 * over the library saved on the device and keeps it up to date.
 */
export class LibraryState {
  /** What every page and dialog reads; replaced as a whole when the library changes. */
  contents = $state.raw<LibraryContents>(NO_LIBRARY);
  /** The imports, which are no part of the library's entities. */
  jobs = $state<Job[]>([]);
  /** How far this device is with loading the whole library; `contents` can come before. */
  status = $state<"idle" | "loading" | "ready" | "error">("idle");
  source = $state<"network" | "cache">("network");

  readonly #host: LibraryHost;
  /** What the offline database held when it was last shown; see `reload`. */
  #shown: string | null = null;

  constructor(host: LibraryHost) {
    this.#host = host;
    if (browser && "serviceWorker" in navigator) {
      // The first worker, and each one a release brings, starts without this page's list.
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (this.status === "ready") {
          this.#publishProfileMediaAccess();
        }
      });
    }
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

  /** Shows the library as it came with the page, until the device has loaded its own. */
  seed(entities: readonly PublicLibraryEntity[], part?: LibraryPart): void {
    if (this.status === "idle") {
      this.contents = libraryContents(entities, part);
    }
  }

  /** Shows the library made of these entities. */
  load(entities: readonly PublicLibraryEntity[], source: "network" | "cache"): void {
    this.source = source;
    this.#show(entities);
  }

  /** Forgets the library of an account that signed out. */
  clear(): void {
    this.contents = NO_LIBRARY;
    this.jobs = [];
    this.status = "idle";
    this.#shown = null;
  }

  /** Marks the library failed, unless it already shows one. */
  fail(): void {
    if (this.status !== "ready") {
      this.status = "error";
    }
  }

  /** Shows what the offline database holds now, with the changes that are still to be sent. */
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
    // The page may have come with these already.
    if (this.contents.extent !== "whole" || this.contents.entities !== entities) {
      this.contents = libraryContents(entities);
    }
    this.status = "ready";
    this.#publishProfileMediaAccess();
  }

  /** Tells the service worker which media URLs this profile may read. */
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

  /** Queues a command for the signed-in user and syncs it; does nothing while signed out. */
  async #command(command: unknown): Promise<boolean> {
    const user = this.#host.user;
    if (!user) {
      return false;
    }
    // Shown at once from the queue; sent after, so that a dialog need not wait for the server.
    // A change the server refuses leaves the queue, and the next reload takes it off the screen.
    await enqueueLibraryCommand(this.#host.client, user.id, command);
    await this.reload();
    this.#host.syncInBackground();
    return true;
  }

  // Reading the library.

  readonly #trackLookup = $derived(new Map(this.tracks.map((track) => [track.id, track])));

  /** A track of the library, or null for one it no longer has. */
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

  /** The tracks of a collection to play, or none while only some of them are here. */
  playableTracks(collection: Collection): Track[] {
    const tracks = this.tracksFor(collection.trackIds);
    const complete =
      this.contents.extent === "whole" ||
      (collection.trackCount !== undefined && tracks.length >= collection.trackCount);
    return complete ? tracks : [];
  }

  /** How many albums and tracks carry each tag directly. */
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

  /** Albums or artists to merge a collection into, the likely duplicates by name first. */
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
        (entity): entity is Extract<PublicLibraryEntity, { entityType: "image" }> =>
          entity.entityType === "image" &&
          entity.owner.type === owner.type &&
          entity.owner.id === owner.id,
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  attachment(id: string) {
    return this.#entities.find(
      (entity): entity is Extract<PublicLibraryEntity, { entityType: "attachment" }> =>
        entity.entityType === "attachment" && entity.id === id,
    );
  }

  /** The files kept with an album, such as rip logs and booklets, by name. */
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

  /** Exports tracks or collections as one ZIP archive the server streams. */
  exportArchive(ids: readonly string[], quality: MediaQuality) {
    return exportArchive(this.#host.client, ids, quality);
  }

  // Playlists.

  /** Creates a playlist, with these tracks in it from the start. */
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
      (entity): entity is Extract<PublicLibraryEntity, { entityType: "playlist" }> =>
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

  /** Creates an artist with this name, as an edit form offers for a name the library lacks. */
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

  /** Creates an album with this title, credited like the track it is made for. */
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
   * The IDs of tags with the given names, in order. Creates the tags that do not exist yet, so
   * edit dialogs can accept new names.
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

  async uploadCollectionArtwork(
    owner: { type: "album" | "artist"; id: string },
    file: File,
    onProgress: (progress: UploadProgress) => void,
  ) {
    return this.uploadCollectionImage(owner, file, "artwork", onProgress);
  }

  async uploadCollectionImage(
    owner: ImageOwner,
    file: File,
    role: "artwork" | "heroBackground" | null,
    onProgress: (progress: UploadProgress) => void,
  ) {
    const client = this.#host.client;
    const existingImageIds = new Set(this.collectionImages(owner).map((image) => image.id));
    // An image converted on this device does not need the server's media processing.
    if (!this.#host.imports.convertsLocally && !(await this.#host.refreshMediaReadiness())) {
      throw new LocalizedError(msg`Media processing is temporarily unavailable.`);
    }
    if (!this.#host.user || uploadKind(file) !== "image") {
      throw new LocalizedError(msg`Choose an image file`);
    }
    const job = await this.#host.imports.uploading(async () => {
      const result = await uploadFile(client, file, onProgress, undefined, {
        kind: "image",
        imageOwner: owner,
        imageRole: role,
      });
      if (result.job) {
        return result.job;
      }
      // Converted where this device converts imports, as music is.
      await this.#host.imports.handOver(result.sourceFileId, file);
      return await this.#host.imports.commit(result.sourceId, [result.sourceFileId]);
    });
    // Encoding the largest variant of a big image can take a while; the wait grows to 5 s
    // between checks and gives up after about three minutes.
    const deadline = Date.now() + 180_000;
    for (let delay = 1_000; Date.now() < deadline; delay = Math.min(delay * 1.5, 5_000)) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      const { status } = await getJob(client, job.id);
      if (status === "failed") {
        throw new LocalizedError(msg`Image processing failed`);
      }
      if (status !== "succeeded") {
        continue;
      }
      await this.#host.sync();
      if (!this.collectionImages(owner).some((image) => !existingImageIds.has(image.id))) {
        throw new LocalizedError(msg`The processed image was not added`);
      }
      return;
    }
    throw new LocalizedError(
      msg`The image is still being processed. It appears once processing finishes.`,
    );
  }

  // Attachments.

  /** Keeps files with an album as they are, one after another. */
  async addAttachments(
    albumId: string,
    files: readonly File[],
    onProgress: (index: number, progress: UploadProgress) => void,
  ) {
    for (const file of files) {
      checkAttachment(file);
    }
    try {
      await this.#host.imports.uploading(async () => {
        for (const [index, file] of files.entries()) {
          await uploadFile(
            this.#host.client,
            file,
            (progress) => {
              onProgress(index, progress);
            },
            undefined,
            { attachmentAlbumId: albumId },
          );
        }
      });
    } catch (error) {
      // Those before the one that failed are with the album already.
      this.#host.syncInBackground();
      throw error;
    }
    await this.#host.sync();
  }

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

/** Refuses a file that the server would not keep with an album, before anything is sent. */
function checkAttachment(file: File) {
  if (uploadKind(file) === "audio") {
    throw new LocalizedError(msg`“${file.name}” is music. Import it instead.`);
  }
  if (file.size === 0) {
    throw new LocalizedError(msg`“${file.name}” is empty`);
  }
  const limit = companionFileLimit({
    kind: "supplemental",
    filename: file.name,
  });
  if (limit !== null && file.size > limit) {
    throw new LocalizedError(
      msg`“${file.name}” is larger than ${String(limit / (1024 * 1024))} MB`,
    );
  }
}

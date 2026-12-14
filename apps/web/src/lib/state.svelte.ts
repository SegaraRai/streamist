import { browser, dev } from "$app/env";
import { msg } from "@lingui/core/macro";
import {
  createPlaybackBackend,
  type PlaybackBackend,
  type PlaybackMedia,
} from "@streamist/client/playback";
import {
  createPlaybackPresentationModel,
  transitionPlaybackPresentation,
  type PlaybackPresentationMode,
  type PlaybackPresentationSnapshot,
  type PlaybackSourceContext,
} from "@streamist/client/playback-presentation";
import type {
  MediaQuality,
  PlaybackState,
  Profile,
  PublicLibraryEntity,
  User,
} from "@streamist/core";
import { isStreamingMediaType, PlaybackStateSchema, tagNameKey, uploadKind } from "@streamist/core";
import { getContext, setContext } from "svelte";

import {
  cacheLibrarySnapshot,
  deviceId,
  fixturesEnabled,
  flushLibraryCommands,
  getJobs,
  getSession,
  getSystemReadiness,
  getTrackText,
  loadSnapshot,
  pullChanges,
  queueLibraryCommand,
  uuidV7,
  type TrackText,
} from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { errorMessage, LocalizedError, type UiMessage } from "#lib/i18n.ts";
import { rememberTrack } from "#lib/library/history.ts";
import { viewLibrary } from "#lib/library/library-view.ts";
import { databaseFor } from "#lib/offline/db.ts";
import { saveMedia } from "#lib/offline/media-download.ts";
import { offlineTrackUrl } from "#lib/offline/offline-media.ts";
import {
  PlaybackSync,
  type PlaybackConnectionState,
  type PlaybackRole,
} from "#lib/playback/playback-sync.ts";
import type { FixtureProfileId } from "#lib/profiles/fixtures.ts";
import {
  storedPlaybackQuality,
  storePlaybackQuality,
  type PlaybackQuality,
} from "#lib/settings/device-settings.ts";
import { getProfiles, selectProfile } from "#lib/settings/settings.ts";
import type { Collection, Job, LibrarySnapshot, Track } from "#lib/types.ts";
import { commitUploadSource, uploadFile, type UploadProgress } from "#lib/upload/upload.ts";
import { openProfile } from "#platform/client";

/**
 * The signed-in app of one scope. The root layout creates it for the page's client context and
 * passes it down with `useApp()`; it never changes account or profile in place.
 */
export class AppState {
  readonly client: ClientContext;

  library = $state<LibrarySnapshot>({
    tracks: [],
    collections: [],
    tags: [],
    jobs: [],
    updatedAt: new Date().toISOString(),
  });
  user = $state<User | null>(null);
  profiles = $state<Profile[]>([]);
  activeProfileId = $state<string | null>(null);
  loaded = $state(false);
  libraryStatus = $state<"idle" | "loading" | "ready" | "error">("idle");
  playerRestoreStatus = $state<"idle" | "restoring" | "ready" | "error">("idle");
  error = $state<UiMessage | null>(null);
  jobsNextCursor = $state<string | null>(null);
  jobsHaveMore = $state(false);
  source = $state<"network" | "cache" | "fixture">("network");
  fixtureProfile = $state<FixtureProfileId>("standard");
  online = $state(true);
  mediaTransformAvailable = $state(fixturesEnabled);
  queue = $state<Track[]>([]);
  current = $state<Track | null>(null);
  playing = $state(false);
  playbackPresentationMode = $state<PlaybackPresentationMode>("compact");
  playbackPanelView = $state<"now-playing" | "queue" | "history">("now-playing");
  playbackViewTransitionTarget = $state<"player" | "sidebar" | null>(null);
  collectionViewTransitionTarget = $state<string | null>(null);
  playbackReturnUrl = $state<string | null>(null);
  playbackSourceContext = $state<PlaybackSourceContext>({
    kind: "library",
    title: "Your library",
  });
  shuffle = $state(false);
  repeat = $state<"off" | "all" | "one">("off");
  quality = $state<PlaybackQuality>("auto");
  selectedVariantId = $state<string | null>(null);
  playbackSessionId = $state<string | null>(null);
  playbackRole = $state<PlaybackRole>("participant");
  playbackConnection = $state<PlaybackConnectionState>("disconnected");
  position = $state(0);
  volume = $state(0.72);

  #countFormat = $derived(new Intl.NumberFormat(this.user?.locale ?? "en"));
  #audio: PlaybackBackend | null = null;
  #entities: PublicLibraryEntity[] = [];
  #initialising: Promise<void> | null = null;
  #lastPlayerPersist = 0;
  #playbackSync: PlaybackSync | null = null;
  #applyingRemotePlayback = false;
  #readinessTimer: ReturnType<typeof setInterval> | null = null;
  #trackTexts = new Map<string, Promise<TrackText>>();
  #currentText = $state<(TrackText & { trackId: string }) | null>(null);

  constructor(client: ClientContext) {
    this.client = client;
    this.activeProfileId = client.profile;
  }

  readonly playback = createPlaybackPresentationModel<Track>({
    snapshot: () => this.#playbackPresentationSnapshot(),
    actions: {
      play: (track, context) => this.play(track, context),
      toggle: () => this.toggle(),
      playNext: () => this.playNext(),
      playPrevious: () => this.playPrevious(),
      seek: (positionSeconds) => this.seek(positionSeconds),
      setVolume: (volume) => this.setVolume(volume),
      toggleShuffle: () => this.toggleShuffle(),
      cycleRepeat: () => this.cycleRepeat(),
      moveInQueue: (from, to) => this.moveInQueue(from, to),
      removeFromQueue: (trackId) => this.removeFromQueue(trackId),
      playNextAfterCurrent: (track) => this.playNextAfterCurrent(track),
      transition: (transition) => {
        this.playbackPresentationMode = transitionPlaybackPresentation(
          this.playbackPresentationMode,
          transition,
        );
      },
    },
  });

  get queueOpen(): boolean {
    return this.playbackPresentationMode === "desktop-panel";
  }

  set queueOpen(open: boolean) {
    this.playbackPresentationMode = open ? "desktop-panel" : "compact";
  }

  get activeProfile(): Profile | null {
    return this.profiles.find(({ id }) => id === this.activeProfileId) ?? null;
  }

  get ownerProfile(): Profile | null {
    return this.profiles.find(({ kind }) => kind === "owner") ?? null;
  }

  get canManageLibrary(): boolean {
    return this.activeProfile?.kind !== "managed";
  }

  formatCount(value: number): string {
    return this.#countFormat.format(value);
  }

  seedSession(session: { user: User; revision: number } | null) {
    if (browser && session && !this.user) {
      this.user = session.user;
    }
  }

  initialise(
    session: { user: User; revision: number } | null = null,
    fixtureProfile: FixtureProfileId | null = null,
    initialLibrary: {
      entities: PublicLibraryEntity[];
      revision: number;
      profileId?: string | null;
    } | null = null,
  ): Promise<void> {
    return (this.#initialising ??= this.#start(session, fixtureProfile, initialLibrary));
  }

  async #start(
    initialSession: { user: User; revision: number } | null,
    initialFixtureProfile: FixtureProfileId | null,
    initialLibrary: {
      entities: PublicLibraryEntity[];
      revision: number;
      profileId?: string | null;
    } | null,
  ) {
    if (!browser) {
      return;
    }
    this.libraryStatus = "loading";
    this.playerRestoreStatus = "restoring";
    this.quality = storedPlaybackQuality();
    this.online = navigator.onLine;
    this.#audio = await createPlaybackBackend(this.client.scope);
    await this.#audio.setVolume(this.volume);
    this.#audio.addEventListener("timeupdate", () => {
      if (this.#audio) {
        this.position = this.#audio.positionSeconds;
        if (Date.now() - this.#lastPlayerPersist > 5_000) {
          this.#lastPlayerPersist = Date.now();
          void this.#persistPlayer();
          this.#broadcastPlayback();
        }
      }
    });
    this.#audio.addEventListener("ended", () => void this.#onEnded());
    this.#audio.addEventListener("nexttrack", () => void this.playNext());
    this.#audio.addEventListener("previoustrack", () => void this.playPrevious());
    this.#audio.addEventListener("play", () => (this.playing = true));
    this.#audio.addEventListener("pause", () => {
      this.playing = false;
      void this.#persistPlayer();
    });
    window.addEventListener("online", () => {
      this.online = true;
      if (this.user) {
        void this.#trySync();
        void this.refreshMediaReadiness();
      }
    });
    window.addEventListener("offline", () => (this.online = false));
    try {
      if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
        const { fixtureStorageKey, fixtureImageEntities, fixtureLibraryFor, isFixtureProfileId } =
          await import("#fixtures");
        const storedProfile = localStorage.getItem(fixtureStorageKey);
        this.fixtureProfile =
          initialFixtureProfile ?? (isFixtureProfileId(storedProfile) ? storedProfile : "standard");
        localStorage.setItem(fixtureStorageKey, this.fixtureProfile);
        this.library = fixtureLibraryFor(this.fixtureProfile);
        this.#entities = fixtureImageEntities(this.library);
        this.source = "fixture";
        this.libraryStatus = "ready";
        this.playerRestoreStatus = "ready";
        return;
      }
      const session = initialSession ?? (await getSession(this.client));
      if (!session) {
        return;
      }
      this.user = session.user;
      const profileData = await getProfiles(this.client);
      this.profiles = profileData.profiles;
      this.activeProfileId = profileData.activeProfileId;
      this.client.chooseProfile(profileData.activeProfileId);
      void this.refreshMediaReadiness();
      if (!this.#readinessTimer) {
        this.#readinessTimer = setInterval(() => void this.refreshMediaReadiness(), 15_000);
      }
      if (
        initialLibrary &&
        (!initialLibrary.profileId || initialLibrary.profileId === this.activeProfileId)
      ) {
        this.#entities = initialLibrary.entities;
        this.library = viewLibrary(initialLibrary.entities);
        this.source = "network";
        this.libraryStatus = "ready";
        this.#publishProfileMediaAccess();
        await this.#restorePlayer();
        this.playerRestoreStatus = "ready";
        void cacheLibrarySnapshot(this.client, session.user.id, initialLibrary)
          .then(() => {
            if (this.online) {
              void this.#trySync();
            }
          })
          .catch((error: unknown) => {
            this.error = errorMessage(error, msg`Unable to load library`);
          });
        return;
      }
      const result = await loadSnapshot(this.client, session.user.id);
      this.#entities = result.entities;
      this.source = result.source;
      this.library = viewLibrary(result.entities);
      this.libraryStatus = "ready";
      this.#publishProfileMediaAccess();
      await this.#restorePlayer();
      this.playerRestoreStatus = "ready";
      if (this.online) {
        void this.#trySync();
      }
    } catch (error) {
      if (this.libraryStatus !== "ready") {
        this.libraryStatus = "error";
      }
      if (this.playerRestoreStatus !== "ready") {
        this.playerRestoreStatus = "error";
      }
      this.error = errorMessage(error, msg`Unable to load library`);
      throw error;
    } finally {
      this.loaded = true;
    }
  }

  async sync() {
    if (!this.user) {
      return;
    }
    await flushLibraryCommands(this.client, this.user.id);
    await pullChanges(this.client, this.user.id);
    await this.#refreshLibraryEntities();
    await this.refreshJobs();
  }

  async #refreshLibraryEntities() {
    if (!this.user) {
      return;
    }
    const records = await databaseFor(this.client, this.user.id).entities.toArray();
    this.#entities = records.map(({ value }) => value);
    this.library = viewLibrary(this.#entities);
    this.libraryStatus = "ready";
    this.#publishProfileMediaAccess();
  }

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

  async switchProfile(profileId: string): Promise<void> {
    if (!this.profiles.some(({ id }) => id === profileId) || profileId === this.activeProfileId) {
      return;
    }
    const profile = this.profiles.find(({ id }) => id === profileId)!;
    if (this.client.choosesProfile) {
      // The browser keeps one profile per session: the server records it in the session cookie.
      await selectProfile(this.client, profileId);
      this.client.chooseProfile(profileId);
    }
    // Another profile is another scope: the page starts over in it.
    location.assign(await openProfile(this.client, profile.kind === "owner" ? null : profileId));
  }

  async #trySync() {
    try {
      await this.sync();
      this.error = null;
    } catch (error) {
      if (error instanceof TypeError) {
        this.online = false;
        return;
      }
      this.error = errorMessage(error, msg`Sync failed`);
    }
  }

  async refreshJobs() {
    if (!this.user || !this.online) {
      return;
    }
    let result;
    try {
      result = await getJobs(this.client, { limit: 30 });
    } catch (error) {
      if (error instanceof TypeError) {
        return;
      }
      throw error;
    }
    const previous = new Map(this.library.jobs.map((job) => [job.id, job.state]));
    const jobs: Job[] = result.jobs.map((job) => ({
      id: String(job.id),
      filename: job.label,
      state:
        job.status === "queued"
          ? "queued"
          : job.status === "running"
            ? "processing"
            : job.status === "succeeded"
              ? "ready"
              : "failed",
      progress: job.progress.percent,
      createdAt: new Date(job.requestedAt).toLocaleString(),
      detail: job.status.replaceAll("_", " "),
    }));
    const refreshedIds = new Set(jobs.map(({ id }) => id));
    const older = this.library.jobs.filter(({ id }) => !refreshedIds.has(id));
    this.library.jobs = [...jobs, ...older];
    if (older.length === 0) {
      this.jobsNextCursor = result.page.nextCursor;
      this.jobsHaveMore = result.page.hasMore;
    }
    const completed = jobs.some(
      (job) =>
        ["queued", "processing"].includes(previous.get(job.id) ?? "") &&
        ["ready", "failed"].includes(job.state),
    );
    if (completed) {
      await pullChanges(this.client, this.user.id);
      await this.#refreshLibraryEntities();
      this.library.jobs = [...jobs, ...older];
    }
  }

  async refreshMediaReadiness(): Promise<boolean> {
    if (!this.user || fixturesEnabled) {
      return this.mediaTransformAvailable;
    }
    try {
      const readiness = await getSystemReadiness(this.client);
      this.mediaTransformAvailable = readiness.capabilities.mediaTransform.available;
    } catch {
      this.mediaTransformAvailable = false;
    }
    return this.mediaTransformAvailable;
  }

  async loadMoreJobs() {
    if (!this.user || !this.online || !this.jobsNextCursor) {
      return;
    }
    const result = await getJobs(this.client, { cursor: this.jobsNextCursor, limit: 30 });
    const existing = new Set(this.library.jobs.map(({ id }) => id));
    this.library.jobs.push(
      ...result.jobs
        .filter(({ id }) => !existing.has(id))
        .map((job) => ({
          id: job.id,
          filename: job.label,
          state:
            job.status === "queued"
              ? ("queued" as const)
              : job.status === "running"
                ? ("processing" as const)
                : job.status === "succeeded"
                  ? ("ready" as const)
                  : ("failed" as const),
          progress: job.progress.percent,
          createdAt: new Date(job.requestedAt).toLocaleString(),
          detail: job.status.replaceAll("_", " "),
        })),
    );
    this.jobsNextCursor = result.page.nextCursor;
    this.jobsHaveMore = result.page.hasMore;
  }

  async play(track: Track, context: readonly Track[] = this.library.tracks) {
    this.playerRestoreStatus = "ready";
    this.current = track;
    const tail = context.filter((candidate) => candidate.id !== track.id);
    this.queue = [track, ...(this.shuffle ? this.#randomized(tail) : tail)];
    this.position = 0;
    await this.#startTrack(track);
  }

  async toggleTrack(track: Track, context = this.library.tracks) {
    if (this.current?.id !== track.id) {
      await this.play(track, context);
      return;
    }
    await this.toggle();
  }

  async playNext() {
    if (!this.current || this.queue.length === 0) {
      return;
    }
    const currentIndex = this.queue.findIndex((track) => track.id === this.current?.id);
    const nextIndex = currentIndex + 1;
    if (nextIndex >= this.queue.length && this.repeat === "off") {
      if (this.#audio) {
        await this.#audio.pause();
      }
      this.position = this.current.duration;
      return;
    }
    const next = this.queue[nextIndex % this.queue.length];
    if (next) {
      await this.#startTrack(next);
    }
  }

  async playPrevious() {
    if (!this.current || this.queue.length === 0) {
      return;
    }
    const currentIndex = this.queue.findIndex((track) => track.id === this.current?.id);
    if (this.position > 5) {
      this.seek(0);
      return;
    }
    const previous = this.queue[(currentIndex - 1 + this.queue.length) % this.queue.length];
    if (previous) {
      await this.#startTrack(previous);
    }
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    if (this.current) {
      const remaining = this.queue.filter(({ id }) => id !== this.current?.id);
      this.queue = [this.current, ...(this.shuffle ? this.#randomized(remaining) : remaining)];
    }
    void this.#persistPlayer();
  }

  cycleRepeat() {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    void this.#persistPlayer();
  }

  async setQuality(value: string) {
    if (value !== "auto" && value !== "low" && value !== "high") {
      return;
    }
    this.quality = value;
    storePlaybackQuality(value);
    if (!this.current || !this.#audio) {
      return;
    }
    const wasPlaying = !this.#audio.paused;
    const position = this.#audio.positionSeconds;
    const media = this.#playbackMedia(this.current);
    if (!media) {
      return;
    }
    await this.#audio.load(media, position);
    if (wasPlaying) {
      await this.#audio.play();
    }
    this.#broadcastPlayback();
  }

  startPlaybackSession(sessionId: string, role: PlaybackRole) {
    if (!this.user || !sessionId.trim()) {
      return;
    }
    this.#playbackSync?.disconnect();
    this.playbackSessionId = sessionId.trim();
    this.playbackRole = role;
    this.#playbackSync = new PlaybackSync({
      sessionId: this.playbackSessionId,
      deviceId: deviceId(this.client, this.user.id),
      role,
      getState: () => this.#playbackState(),
      applyState: (state) => void this.#applyPlaybackState(state),
      onConnection: (connection) => (this.playbackConnection = connection),
    });
    this.#playbackSync.connect();
  }

  stopPlaybackSession() {
    this.#playbackSync?.disconnect();
    this.#playbackSync = null;
    this.playbackSessionId = null;
    this.playbackConnection = "disconnected";
  }

  removeFromQueue(trackId: string) {
    this.queue = this.queue.filter((track) => track.id !== trackId);
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  moveInQueue(from: number, to: number) {
    const next = [...this.queue];
    const [track] = next.splice(from, 1);
    if (!track) {
      return;
    }
    next.splice(to, 0, track);
    this.queue = next;
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  async toggle() {
    if (!this.current) {
      const first = this.library.tracks[0];
      if (first) {
        await this.play(first);
      }
    } else if (this.#audio) {
      if (this.#audio.paused) {
        await this.#audio.play();
      } else {
        await this.#audio.pause();
      }
    }
  }

  seek(value: number) {
    if (this.#audio) {
      void this.#audio.seek(value);
    }
    this.position = value;
    this.#broadcastPlayback();
  }

  setVolume(value: number) {
    this.volume = value;
    if (this.#audio) {
      void this.#audio.setVolume(value);
    }
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  clearSession() {
    this.stopPlaybackSession();
    if (this.#audio) {
      void this.#audio.clear();
    }
    this.current = null;
    this.queue = [];
    this.user = null;
    this.playerRestoreStatus = "ready";
  }

  async switchFixtureProfile(profile: FixtureProfileId) {
    if (!dev || import.meta.env.VITE_USE_FIXTURES !== "true" || profile === this.fixtureProfile) {
      return;
    }
    const { fixtureStorageKey, fixtureImageEntities, fixtureLibraryFor } =
      await import("#fixtures");
    if (this.#audio) {
      void this.#audio.clear();
    }
    this.stopPlaybackSession();
    this.current = null;
    this.queue = [];
    this.playing = false;
    this.position = 0;
    this.selectedVariantId = null;
    this.playbackPresentationMode = "compact";
    this.playbackPanelView = "now-playing";
    this.fixtureProfile = profile;
    this.library = fixtureLibraryFor(profile);
    this.#entities = fixtureImageEntities(this.library);
    this.libraryStatus = "ready";
    this.playerRestoreStatus = "ready";
    localStorage.setItem(fixtureStorageKey, profile);
  }

  dismissError() {
    this.error = null;
  }

  tracksFor(ids: string[]): Track[] {
    const lookup = new Map(this.library.tracks.map((track) => [track.id, track]));
    return ids.flatMap((id) => {
      const track = lookup.get(id);
      return track ? [track] : [];
    });
  }

  tracksForCollection(collection: Collection): Track[] {
    if (collection.kind === "album") {
      return this.tracksFor(collection.trackIds);
    }
    return this.library.tracks.filter(
      (track) =>
        track.primaryArtistId === collection.id ||
        track.credits?.some((credit) => credit.artistId === collection.id),
    );
  }

  async createPlaylist(title: string): Promise<string | null> {
    if (!this.user || !title.trim()) {
      return null;
    }
    const playlistId = uuidV7();
    await queueLibraryCommand(this.client, this.user.id, {
      type: "playlist.create",
      playlistId,
      title: title.trim(),
      trackIds: [],
    });
    await this.sync();
    return playlistId;
  }

  async renamePlaylist(id: string, title: string) {
    if (!this.user || !title.trim()) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "playlist.update",
      playlistId: id,
      patch: { title: title.trim() },
    });
    await this.sync();
  }

  async deletePlaylist(id: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "playlist.delete",
      playlistId: id,
    });
    await this.sync();
  }

  async addTrackToPlaylist(playlistId: string, trackId: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "playlist.tracks.add",
      playlistId,
      trackIds: [trackId],
    });
    await this.sync();
  }

  playNextAfterCurrent(track: Track) {
    this.queue = this.queue.filter(({ id }) => id !== track.id);
    const index = this.current
      ? Math.max(0, this.queue.findIndex(({ id }) => id === this.current?.id) + 1)
      : 0;
    this.queue.splice(index, 0, track);
    this.queue = [...this.queue];
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  async updateTrack(trackId: string, patch: Record<string, unknown>) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, { type: "track.update", trackId, patch });
    await this.sync();
  }

  async deleteTrack(trackId: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, { type: "track.delete", trackId });
    await this.sync();
  }

  async removePlaylistEntry(playlistId: string, entryId: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "playlist.entries.remove",
      playlistId,
      entryIds: [entryId],
    });
    await this.sync();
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
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "playlist.entries.reorder",
      playlistId,
      entryId,
      ...position,
    });
    await this.sync();
  }

  async editCollection(id: string, patch: Record<string, unknown>) {
    const entity = this.#entities.find(
      (candidate) =>
        candidate.id === id &&
        (candidate.entityType === "album" || candidate.entityType === "artist"),
    );
    if (!this.user || !entity) {
      return;
    }
    await queueLibraryCommand(
      this.client,
      this.user.id,
      entity.entityType === "album"
        ? {
            type: "album.update",
            albumId: entity.id,
            patch,
          }
        : {
            type: "artist.update",
            artistId: entity.id,
            patch,
          },
    );
    await this.sync();
  }

  /**
   * The IDs of tags with the given names, in order. Creates the tags that do not exist yet, so
   * edit dialogs can accept new names.
   */
  async resolveTagIds(names: readonly string[]): Promise<string[]> {
    if (!this.user) {
      return [];
    }
    const byName = new Map(this.library.tags.map((tag) => [tagNameKey(tag.name), tag.id]));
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
        await queueLibraryCommand(this.client, this.user.id, {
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
    if (!this.user || !name.trim()) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "tag.update",
      tagId,
      patch: { name: name.trim() },
    });
    await this.sync();
  }

  async deleteTag(tagId: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, { type: "tag.delete", tagId });
    await this.sync();
  }

  /** How many albums and tracks carry each tag directly. */
  tagUsage(): Map<string, { albums: number; tracks: number }> {
    const usage = new Map<string, { albums: number; tracks: number }>();
    const count = (tags: readonly { id: string }[] | undefined, kind: "albums" | "tracks") => {
      for (const { id } of tags ?? []) {
        const entry = usage.get(id) ?? { albums: 0, tracks: 0 };
        entry[kind] += 1;
        usage.set(id, entry);
      }
    };
    for (const collection of this.library.collections) {
      if (collection.kind === "album") {
        count(collection.tags, "albums");
      }
    }
    for (const track of this.library.tracks) {
      count(track.tags, "tracks");
    }
    return usage;
  }

  collectionTargets(kind: "album" | "artist", excludeId: string) {
    return this.library.collections
      .filter((collection) => collection.kind === kind && collection.id !== excludeId)
      .map((collection) => ({ id: collection.id, title: collection.title }));
  }

  recentCollectionTargets(kind: "album" | "artist", excludeId: string, limit = 5) {
    return this.library.collections
      .filter((collection) => collection.kind === kind && collection.id !== excludeId)
      .toSorted((left, right) => {
        const updated = Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? "");
        return updated || left.title.localeCompare(right.title);
      })
      .slice(0, limit)
      .map((collection) => ({ id: collection.id, title: collection.title }));
  }

  collectionById(kind: "album" | "artist", id: string) {
    return this.library.collections.find(
      (collection) => collection.kind === kind && collection.id === id,
    );
  }

  albums() {
    return this.#entities
      .filter((entity) => entity.entityType === "album")
      .map((album) => ({ id: album.id, title: album.title }));
  }

  artists() {
    return this.#entities
      .filter((entity) => entity.entityType === "artist")
      .map((artist) => ({ id: artist.id, title: artist.name }));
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

  /** Downloads original or encoded files of tracks, images or collections to this device. */
  saveMedia(ids: readonly string[], quality: MediaQuality, options?: { includeArtwork?: boolean }) {
    return saveMedia(this.client, this.#entities, ids, quality, options);
  }

  collectionImages(owner: { type: "album" | "artist" | "playlist"; id: string }) {
    return this.#entities
      .filter(
        (entity): entity is Extract<PublicLibraryEntity, { entityType: "image" }> =>
          entity.entityType === "image" &&
          entity.owner.type === owner.type &&
          entity.owner.id === owner.id,
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async renameImage(imageId: string, name: string) {
    if (!this.user || !name.trim()) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "image.update",
      imageId,
      patch: { name: name.trim() },
    });
    await this.sync();
  }

  async replaceImageRole(
    owner: { type: "album" | "artist" | "playlist"; id: string },
    role: "artwork" | "heroBackground",
    imageId: string | null,
  ) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "image.role.replace",
      owner,
      role,
      imageId,
    });
    await this.sync();
  }

  async deleteImage(imageId: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, { type: "image.delete", imageId });
    await this.sync();
  }

  async clearCollectionImages(id: string) {
    if (!this.user) {
      return;
    }
    const entity = this.#entities.find((candidate) => candidate.id === id);
    if (
      entity?.entityType !== "album" &&
      entity?.entityType !== "artist" &&
      entity?.entityType !== "playlist"
    ) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "artwork.clear",
      owner: { type: entity.entityType, id: entity.id },
    });
    await this.sync();
  }

  async mergeAlbums(sourceId: string, targetId: string): Promise<void> {
    if (!this.user || sourceId === targetId) {
      return;
    }
    await queueLibraryCommand(this.client, this.user.id, {
      type: "album.merge",
      sourceAlbumId: sourceId,
      targetAlbumId: targetId,
    });
    await this.sync();
  }

  async deleteCollection(kind: "album" | "artist", id: string) {
    if (!this.user) {
      return;
    }
    await queueLibraryCommand(
      this.client,
      this.user.id,
      kind === "album"
        ? { type: "album.delete", albumId: id }
        : { type: "artist.delete", artistId: id },
    );
    await this.sync();
  }

  async uploadCollectionArtwork(
    owner: { type: "album" | "artist"; id: string },
    file: File,
    onProgress: (progress: UploadProgress) => void,
  ) {
    return this.uploadCollectionImage(owner, file, "artwork", onProgress);
  }

  async uploadCollectionImage(
    owner: { type: "album" | "artist" | "playlist"; id: string },
    file: File,
    role: "artwork" | "heroBackground" | null,
    onProgress: (progress: UploadProgress) => void,
  ) {
    const existingImageIds = new Set(this.collectionImages(owner).map((image) => image.id));
    if (!(await this.refreshMediaReadiness())) {
      throw new LocalizedError(msg`Media processing is temporarily unavailable.`);
    }
    if (!this.user || uploadKind(file) !== "image") {
      throw new LocalizedError(msg`Choose an image file`);
    }
    const result = await uploadFile(this.client, file, onProgress, undefined, {
      kind: "image",
      imageOwner: owner,
      imageName: file.name,
      imageRole: role,
    });
    const job =
      result.job ?? (await commitUploadSource(this.client, result.sourceId, [result.sourceFileId]));
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const jobs = (await getJobs(this.client)).jobs;
      const current = jobs.find(({ id }) => id === job.id);
      if (current?.status === "failed") {
        throw new LocalizedError(msg`Artwork processing failed`);
      }
      if (current?.status !== "succeeded") {
        continue;
      }
      await this.sync();
      if (!this.collectionImages(owner).some((image) => !existingImageIds.has(image.id))) {
        throw new LocalizedError(msg`Processed artwork was not attached`);
      }
      return;
    }
    throw new LocalizedError(msg`Artwork processing is still pending; retry attachment later`);
  }

  playlists() {
    return this.#entities.filter((entity) => entity.entityType === "playlist");
  }

  recentPlaylists(limit = 5) {
    return this.library.collections
      .filter((collection) => collection.kind === "playlist")
      .toSorted((left, right) => {
        const updated = Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? "");
        return updated || left.title.localeCompare(right.title);
      })
      .slice(0, limit)
      .map((collection) => ({ id: collection.id, title: collection.title }));
  }

  async #restorePlayer() {
    if (!this.user) {
      return;
    }
    const saved = await databaseFor(this.client, this.user.id).player.get("player");
    if (!saved) {
      return;
    }
    this.queue = this.tracksFor(saved.queueIds);
    this.current = this.library.tracks.find((track) => track.id === saved.currentId) ?? null;
    this.#showCurrentText();
    this.position = saved.position;
    this.volume = saved.volume;
    if (this.#audio) {
      await this.#audio.setVolume(saved.volume);
      if (this.current?.audioUrl) {
        const media = this.#playbackMedia(this.current);
        if (media) {
          await this.#audio.load(media, saved.position);
        }
      }
    }
  }

  async #persistPlayer() {
    if (!this.user) {
      return;
    }
    await databaseFor(this.client, this.user.id).player.put({
      key: "player",
      queueIds: this.queue.map(({ id }) => id),
      currentId: this.current?.id ?? null,
      position: this.position,
      volume: this.volume,
    });
  }

  async #onEnded() {
    if (this.repeat === "one" && this.current) {
      await this.#startTrack(this.current);
      return;
    }
    await this.playNext();
  }

  /**
   * Reads a track's comment and lyrics, once per track version: the library snapshot leaves them
   * out.
   */
  trackText(track: Track): Promise<TrackText> {
    const key = `${track.id}@${track.updatedAt ?? ""}`;
    let text = this.#trackTexts.get(key);
    if (!text) {
      text = getTrackText(this.client, track.id);
      text.catch(() => this.#trackTexts.delete(key));
      this.#trackTexts.set(key, text);
    }
    return text;
  }

  #showCurrentText() {
    const track = this.current;
    if (!track || this.#currentText?.trackId === track.id) {
      return;
    }
    this.trackText(track).then(
      (text) => {
        if (this.current?.id === track.id) {
          this.#currentText = { trackId: track.id, ...text };
        }
      },
      // Lyrics are optional: offline or failed reads leave the panel without them.
      () => {},
    );
  }

  async #startTrack(track: Track) {
    this.current = track;
    this.#showCurrentText();
    this.position = 0;
    const media = this.#playbackMedia(track);
    if (this.#audio && media) {
      await this.#audio.load(media);
      await this.#audio.play();
    } else {
      this.playing = false;
    }
    this.#updateMediaSession();
    if (this.user) {
      rememberTrack(this.client, track.id, this.user.id);
    }
    await this.#persistPlayer();
    this.#broadcastPlayback();
  }

  #audioUrl(track: Track): string | undefined {
    if (this.user) {
      const offline = offlineTrackUrl(this.client, this.user.id, track.id);
      if (offline) {
        return offline;
      }
    }
    const variants = (track.variants ?? []).filter(({ mediaType }) =>
      isStreamingMediaType(mediaType),
    );
    if (this.selectedVariantId) {
      const selected = variants.find(({ id }) => id === this.selectedVariantId);
      if (selected) {
        return selected.audioUrl;
      }
    }
    if (this.quality === "low") {
      return (
        variants.find(
          ({ format, purpose, mediaType }) =>
            format.toLowerCase() === "opus" &&
            purpose === "stream" &&
            mediaType.startsWith("audio/webm"),
        )?.audioUrl ?? track.audioUrl
      );
    }
    if (this.quality === "high") {
      return (
        variants.find(
          ({ format, purpose, mediaType }) =>
            format.toLowerCase() === "opus" &&
            purpose === "download" &&
            mediaType.startsWith("audio/webm"),
        )?.audioUrl ?? track.audioUrl
      );
    }
    return track.audioUrl ?? variants.at(0)?.audioUrl;
  }

  #playbackMedia(track: Track): PlaybackMedia | undefined {
    const source = this.#audioUrl(track);
    if (!source) {
      return undefined;
    }
    return {
      source,
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.artwork ? (track.artwork.canonicalSrc ?? track.artwork.src) : undefined,
      mediaType: track.variants?.find(({ audioUrl }) => audioUrl === source)?.mediaType,
      byteSize: track.variants?.find(({ audioUrl }) => audioUrl === source)?.byteSize,
      durationSeconds: track.duration,
      locale: this.user?.locale,
    };
  }

  #randomized<T>(values: readonly T[]): T[] {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index--) {
      const target = Math.floor(Math.random() * (index + 1));
      const current = result[index];
      const replacement = result[target];
      if (current !== undefined && replacement !== undefined) {
        result[index] = replacement;
        result[target] = current;
      }
    }
    return result;
  }

  #playbackState(): PlaybackState {
    return PlaybackStateSchema.parse({
      currentTrackId: this.current?.id ?? null,
      queueIds: this.queue.map(({ id }) => id),
      positionMs: Math.max(0, Math.round(this.position * 1000)),
      playing: this.playing,
      volume: this.volume,
      repeat: this.repeat,
      shuffled: this.shuffle,
      quality: this.quality,
      selectedVariantId: this.selectedVariantId,
    });
  }

  async #applyPlaybackState(state: PlaybackState) {
    this.#applyingRemotePlayback = true;
    try {
      this.queue = this.tracksFor(state.queueIds);
      this.current =
        this.library.tracks.find(({ id }) => id === state.currentTrackId) ?? this.queue[0] ?? null;
      this.position = state.positionMs / 1000;
      this.volume = state.volume;
      this.repeat = state.repeat;
      this.shuffle = state.shuffled;
      if (this.#audio) {
        await this.#audio.setVolume(state.volume);
        const media = this.current ? this.#playbackMedia(this.current) : undefined;
        if (media && this.#audio.source !== new URL(media.source, location.href).href) {
          await this.#audio.load(media, this.position);
        } else {
          await this.#audio.seek(this.position);
        }
        if (state.playing) {
          await this.#audio.play();
        } else {
          await this.#audio.pause();
        }
      }
    } finally {
      this.#applyingRemotePlayback = false;
    }
  }

  #broadcastPlayback() {
    if (!this.#applyingRemotePlayback) {
      this.#playbackSync?.publish();
    }
  }

  #playbackPresentationSnapshot(): PlaybackPresentationSnapshot<Track> {
    const current = this.current;
    return {
      current,
      queue: this.queue,
      sourceContext: this.playbackSourceContext,
      artwork: current?.artwork ?? null,
      positionSeconds: this.position,
      durationSeconds: current?.duration ?? 0,
      playing: this.playing,
      volume: this.volume,
      lyrics: (this.#currentText?.trackId === current?.id && this.#currentText?.lyrics) || null,
      credits: current?.credits ?? [],
      offline: Boolean(
        this.user && current && offlineTrackUrl(this.client, this.user.id, current.id),
      ),
      outputDevice: {
        id: "default",
        label: "This device",
        kind: this.#audio?.kind ?? "browser",
      },
      shuffle: this.shuffle,
      repeat: this.repeat,
      mode: this.playbackPresentationMode,
    };
  }

  #updateMediaSession() {
    if (!browser || !this.current || !("mediaSession" in navigator)) {
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: this.current.title,
      artist: this.current.artist,
      album: this.current.album,
      artwork: this.current.artwork
        ? [
            {
              src: this.current.artwork.canonicalSrc ?? this.current.artwork.src,
              sizes:
                this.current.artwork.width && this.current.artwork.height
                  ? `${this.current.artwork.width}x${this.current.artwork.height}`
                  : undefined,
            },
          ]
        : undefined,
    });
    navigator.mediaSession.setActionHandler("play", () => void this.#audio?.play());
    navigator.mediaSession.setActionHandler("pause", () => {
      if (this.#audio) {
        void this.#audio.pause();
      }
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => void this.playNext());
    navigator.mediaSession.setActionHandler("previoustrack", () => void this.playPrevious());
    navigator.mediaSession.setActionHandler("seekto", ({ seekTime }) => {
      if (seekTime !== undefined) {
        this.seek(seekTime);
      }
    });
  }
}

const APP_STATE = Symbol("streamist:app");

export function setAppState(app: AppState): AppState {
  return setContext(APP_STATE, app);
}

export function useApp(): AppState {
  const app = getContext<AppState | undefined>(APP_STATE);
  if (!app) {
    throw new Error("useApp() must be called inside the root layout");
  }
  return app;
}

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
  DeviceId,
  MediaQuality,
  PlaybackCommand,
  PlaybackDevice,
  PlaybackSession,
  PlaybackState,
  Profile,
  PublicLibraryEntity,
  TrackId,
  User,
} from "@streamist/core";
import { isStreamingMediaType, playbackPositionMs, tagNameKey, uploadKind } from "@streamist/core";
import { getContext, setContext } from "svelte";

import {
  cacheLibrarySnapshot,
  fixturesEnabled,
  flushLibraryCommands,
  getJobs,
  getSession,
  getSystemReadiness,
  getTrackText,
  loadSnapshot,
  pullChanges,
  queueLibraryCommand,
  deviceId as storedDeviceId,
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
import { defaultPlaybackDeviceName, playbackDeviceKind } from "#lib/playback/device.ts";
import {
  PlaybackConnect,
  type PlaybackConnectHandlers,
  type PlaybackConnectionState,
  type PlaybackLink,
} from "#lib/playback/playback-connect.ts";
import type { FixtureProfileId } from "#lib/profiles/fixtures.ts";
import {
  storedPlaybackQuality,
  storePlaybackQuality,
  type PlaybackQuality,
} from "#lib/settings/device-settings.ts";
import { getProfiles, selectProfile } from "#lib/settings/settings.ts";
import type { Collection, Job, LibrarySnapshot, Track } from "#lib/types.ts";
import { commitUploadSource, uploadFile, type UploadProgress } from "#lib/upload/upload.ts";
import { openProfile, platform } from "#platform/client";

const DEVICE_NAME_KEY = "streamist:playback-device-name";
const FIXTURE_DEVICE_ID = "0198ad68-0e00-7000-8000-00000000f001";
/** How often the playing device re-anchors its position while nothing else changes. */
const POSITION_REPORT_MILLIS = 30_000;

/**
 * Where this page's playback controls act. `local`: this page plays, or no device does.
 * `tab`: another page of this device plays. `remote`: another device plays.
 */
export type PlaybackTarget = "local" | "tab" | "remote";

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
  playbackConnection = $state<PlaybackConnectionState>("disconnected");
  /** The account's connected devices, this one included. */
  playbackDevices = $state<PlaybackDevice[]>([]);
  playbackSession = $state<PlaybackSession | null>(null);
  playbackDeviceName = $state("");
  position = $state(0);
  volume = $state(0.72);

  #countFormat = $derived(new Intl.NumberFormat(this.user?.locale ?? "en"));
  #audio: PlaybackBackend | null = null;
  #entities: PublicLibraryEntity[] = [];
  #initialising: Promise<void> | null = null;
  #lastPlayerPersist = 0;
  #playbackConnect: PlaybackLink | null = null;
  #playbackConnectionId = $state<string | null>(null);
  #playbackDeviceId: DeviceId | null = null;
  /** This device's own volume; `volume` shows the playing device's while another one plays. */
  #localVolume = 0.72;
  #applyingRemotePlayback = false;
  #mirrorTimer: ReturnType<typeof setInterval> | null = null;
  #volumeReportTimer: ReturnType<typeof setTimeout> | null = null;
  #lastPositionReport = 0;
  #previousTarget: PlaybackTarget = "local";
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

  get playbackTarget(): PlaybackTarget {
    const session = this.playbackSession;
    if (
      this.playbackConnection !== "connected" ||
      !session?.activeConnectionId ||
      session.activeConnectionId === this.#playbackConnectionId
    ) {
      return "local";
    }
    return session.activeDeviceId === this.#playbackDeviceId ? "tab" : "remote";
  }

  /** The device that plays, when it is not this page. */
  get playbackRemoteDevice(): PlaybackDevice | null {
    if (this.playbackTarget === "local") {
      return null;
    }
    return (
      this.playbackDevices.find(
        ({ deviceId }) => deviceId === this.playbackSession?.activeDeviceId,
      ) ?? null
    );
  }

  get thisPlaybackDeviceId(): DeviceId | null {
    return this.#playbackDeviceId;
  }

  /** Whether this page is the account's player. */
  get #isPlayer(): boolean {
    return (
      this.#playbackConnectionId !== null &&
      this.playbackSession?.activeConnectionId === this.#playbackConnectionId
    );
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
    this.playbackDeviceName =
      localStorage.getItem(this.client.key(DEVICE_NAME_KEY)) ??
      defaultPlaybackDeviceName(
        playbackDeviceKind(platform, navigator.userAgent),
        navigator.userAgent,
      );
    this.online = navigator.onLine;
    this.#audio = await createPlaybackBackend(this.client.scope);
    await this.#audio.setVolume(this.#localVolume);
    // While another device plays, this page shows that device's playback, not its own audio.
    this.#audio.addEventListener("timeupdate", () => {
      if (this.#audio && this.playbackTarget === "local") {
        this.position = this.#audio.positionSeconds;
        if (Date.now() - this.#lastPlayerPersist > 5_000) {
          this.#lastPlayerPersist = Date.now();
          void this.#persistPlayer();
        }
        if (Date.now() - this.#lastPositionReport > POSITION_REPORT_MILLIS) {
          this.#broadcastPlayback();
        }
      }
    });
    this.#audio.addEventListener("ended", () => void this.#onEnded());
    this.#audio.addEventListener("nexttrack", () => void this.playNext());
    this.#audio.addEventListener("previoustrack", () => void this.playPrevious());
    this.#audio.addEventListener("play", () => {
      if (this.playbackTarget === "local") {
        this.playing = true;
        this.#broadcastPlayback();
      }
    });
    this.#audio.addEventListener("pause", () => {
      if (this.playbackTarget === "local") {
        this.playing = false;
        void this.#persistPlayer();
        this.#broadcastPlayback();
      }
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
        await this.#startPlaybackConnect();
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
        void this.#startPlaybackConnect();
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
      void this.#startPlaybackConnect();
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
    const tail = context.filter((candidate) => candidate.id !== track.id);
    const queue = [track, ...(this.shuffle ? this.#randomized(tail) : tail)];
    if (this.playbackTarget === "remote") {
      this.#remote({
        type: "playTracks",
        trackIds: queue.slice(0, 10_000).map(({ id }) => id as TrackId),
        index: 0,
      });
      return;
    }
    await this.#playQueue(queue, 0);
  }

  async toggleTrack(track: Track, context = this.library.tracks) {
    if (this.current?.id !== track.id) {
      await this.play(track, context);
      return;
    }
    await this.toggle();
  }

  async playNext() {
    if (this.playbackTarget !== "local") {
      this.#remote({ type: "next" });
      return;
    }
    await this.#playNextLocal();
  }

  async playPrevious() {
    if (this.playbackTarget !== "local") {
      this.#remote({ type: "previous" });
      return;
    }
    await this.#playPreviousLocal();
  }

  toggleShuffle() {
    if (this.playbackTarget !== "local") {
      this.#remote({ type: "setShuffle", shuffled: !this.shuffle });
      return;
    }
    this.#setShuffleLocal(!this.shuffle);
  }

  cycleRepeat() {
    const repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    if (this.playbackTarget !== "local") {
      this.#remote({ type: "setRepeat", repeat });
      return;
    }
    this.#setRepeatLocal(repeat);
  }

  async setQuality(value: string) {
    if (value !== "auto" && value !== "low" && value !== "high") {
      return;
    }
    this.quality = value;
    storePlaybackQuality(value);
    if (!this.current || !this.#audio || this.playbackTarget !== "local") {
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
  }

  /** Plays on a device: this one keeps the queue and position of the device that played. */
  async transferPlayback(deviceId: DeviceId) {
    if (deviceId !== this.#playbackDeviceId) {
      this.#playbackConnect?.transfer(deviceId);
      return;
    }
    if (this.playbackTarget !== "local") {
      await this.#takeOver(this.playing);
    }
  }

  /** Sets a device's own volume, wherever it is. */
  setDeviceVolume(deviceId: DeviceId, volume: number) {
    if (deviceId === this.#playbackDeviceId) {
      this.#setLocalVolume(volume);
      return;
    }
    this.#remote({ type: "setVolume", deviceId, volume });
  }

  renamePlaybackDevice(name: string) {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) {
      return;
    }
    this.playbackDeviceName = trimmed;
    localStorage.setItem(this.client.key(DEVICE_NAME_KEY), trimmed);
    this.#playbackConnect?.updateDevice({ name: trimmed });
  }

  removeFromQueue(trackId: string) {
    if (this.playbackTarget !== "local") {
      const index = this.queue.findIndex(({ id }) => id === trackId);
      if (index >= 0) {
        this.#remote({ type: "removeFromQueue", index });
      }
      return;
    }
    this.#removeFromQueueLocal(trackId);
  }

  moveInQueue(from: number, to: number) {
    if (this.playbackTarget !== "local") {
      this.#remote({ type: "moveInQueue", from, to });
      return;
    }
    this.#moveInQueueLocal(from, to);
  }

  async toggle() {
    const target = this.playbackTarget;
    if (target === "remote" || (target === "tab" && this.playing)) {
      this.#remote({ type: this.playing ? "pause" : "play" });
      return;
    }
    if (target === "tab") {
      // Pressing play in a tab plays in that tab.
      await this.#takeOver(true);
      return;
    }
    await this.#toggleLocal();
  }

  seek(value: number) {
    if (this.playbackTarget !== "local") {
      this.position = value;
      this.#remote({ type: "seek", positionMs: Math.max(0, Math.round(value * 1000)) });
      return;
    }
    this.#seekLocal(value);
  }

  setVolume(value: number) {
    const remote = this.playbackRemoteDevice;
    if (remote) {
      this.volume = value;
      this.#remote({ type: "setVolume", deviceId: remote.deviceId, volume: value });
      return;
    }
    this.#setLocalVolume(value);
  }

  clearSession() {
    this.#stopPlaybackConnect();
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
    this.#stopPlaybackConnect();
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
    await this.#startPlaybackConnect();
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
    if (this.playbackTarget !== "local") {
      this.#remote({ type: "enqueue", trackIds: [track.id as TrackId], next: true });
      return;
    }
    this.#enqueueLocal([track], true);
  }

  #enqueueLocal(tracks: readonly Track[], next: boolean) {
    const ids = new Set(tracks.map(({ id }) => id));
    this.queue = this.queue.filter(({ id }) => !ids.has(id));
    const index = !next
      ? this.queue.length
      : this.current
        ? Math.max(0, this.queue.findIndex(({ id }) => id === this.current?.id) + 1)
        : 0;
    this.queue.splice(index, 0, ...tracks);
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
    this.#localVolume = saved.volume;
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
    // While another device plays, this page keeps the playback it last had itself.
    if (!this.user || this.playbackTarget !== "local") {
      return;
    }
    await databaseFor(this.client, this.user.id).player.put({
      key: "player",
      queueIds: this.queue.map(({ id }) => id),
      currentId: this.current?.id ?? null,
      position: this.position,
      volume: this.#localVolume,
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

  // Playback on this page. Every method below acts on this page's own audio.

  async #playQueue(queue: readonly Track[], index: number) {
    const track = queue[index];
    if (!track) {
      return;
    }
    this.playerRestoreStatus = "ready";
    this.queue = [...queue];
    this.position = 0;
    await this.#startTrack(track);
  }

  async #playNextLocal() {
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

  async #playPreviousLocal() {
    if (!this.current || this.queue.length === 0) {
      return;
    }
    const currentIndex = this.queue.findIndex((track) => track.id === this.current?.id);
    if (this.position > 5) {
      this.#seekLocal(0);
      return;
    }
    const previous = this.queue[(currentIndex - 1 + this.queue.length) % this.queue.length];
    if (previous) {
      await this.#startTrack(previous);
    }
  }

  #setShuffleLocal(shuffled: boolean) {
    if (shuffled === this.shuffle) {
      return;
    }
    this.shuffle = shuffled;
    if (this.current) {
      const remaining = this.queue.filter(({ id }) => id !== this.current?.id);
      this.queue = [this.current, ...(this.shuffle ? this.#randomized(remaining) : remaining)];
    }
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  #setRepeatLocal(repeat: "off" | "all" | "one") {
    this.repeat = repeat;
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  #removeFromQueueLocal(trackId: string) {
    this.queue = this.queue.filter((track) => track.id !== trackId);
    void this.#persistPlayer();
    this.#broadcastPlayback();
  }

  #moveInQueueLocal(from: number, to: number) {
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

  async #toggleLocal(play?: boolean) {
    if (!this.current) {
      const first = this.library.tracks[0];
      if (first && play !== false) {
        await this.play(first);
      }
    } else if (this.#audio) {
      if (this.#audio.paused && play !== false) {
        await this.#audio.play();
      } else if (!this.#audio.paused && play !== true) {
        await this.#audio.pause();
      }
    }
  }

  #seekLocal(value: number) {
    if (this.#audio) {
      void this.#audio.seek(value);
    }
    this.position = value;
    this.#broadcastPlayback();
  }

  #setLocalVolume(value: number) {
    this.#localVolume = value;
    if (this.playbackTarget === "local") {
      this.volume = value;
    }
    if (this.#audio) {
      void this.#audio.setVolume(value);
    }
    void this.#persistPlayer();
    // A slider sends many values; the other devices need the last.
    if (this.#volumeReportTimer) {
      clearTimeout(this.#volumeReportTimer);
    }
    this.#volumeReportTimer = setTimeout(() => {
      this.#volumeReportTimer = null;
      this.#playbackConnect?.updateDevice({ volume: this.#localVolume });
    }, 300);
  }

  /** Runs a command another device sent to this page. */
  async #runCommand(command: PlaybackCommand) {
    switch (command.type) {
      case "play":
        await this.#toggleLocal(true);
        return;
      case "pause":
        await this.#toggleLocal(false);
        return;
      case "seek":
        this.#seekLocal(command.positionMs / 1000);
        return;
      case "next":
        await this.#playNextLocal();
        return;
      case "previous":
        await this.#playPreviousLocal();
        return;
      case "playTracks": {
        const queue = this.tracksFor(command.trackIds);
        const index = queue.findIndex(({ id }) => id === command.trackIds[command.index]);
        await this.#playQueue(queue, Math.max(0, index));
        return;
      }
      case "setRepeat":
        this.#setRepeatLocal(command.repeat);
        return;
      case "setShuffle":
        this.#setShuffleLocal(command.shuffled);
        return;
      case "enqueue":
        this.#enqueueLocal(this.tracksFor(command.trackIds), command.next);
        return;
      case "removeFromQueue": {
        const track = this.queue[command.index];
        if (track) {
          this.#removeFromQueueLocal(track.id);
        }
        return;
      }
      case "moveInQueue":
        this.#moveInQueueLocal(command.from, command.to);
        return;
      case "setVolume":
        this.#setLocalVolume(command.volume);
        return;
    }
  }

  // The account's other devices.

  async #startPlaybackConnect() {
    if (this.#playbackConnect) {
      return;
    }
    const fixture = this.source === "fixture";
    if (!fixture && !this.user) {
      return;
    }
    // Fixture pages have no account; one fixed device stands for the browser.
    this.#playbackDeviceId = (
      this.user ? storedDeviceId(this.client, this.user.id) : FIXTURE_DEVICE_ID
    ) as DeviceId;
    const kind = playbackDeviceKind(platform, navigator.userAgent);
    const handlers: PlaybackConnectHandlers = {
      device: () => ({
        deviceId: this.#playbackDeviceId as DeviceId,
        name: this.playbackDeviceName,
        kind,
        canPlay: true,
        volume: this.#localVolume,
      }),
      onConnection: (state) => {
        this.playbackConnection = state;
        this.#playbackConnectionId = this.#playbackConnect?.connectionId ?? null;
        this.#followTarget();
      },
      onDevices: (devices) => {
        this.playbackDevices = devices;
        this.#followTarget();
      },
      onSession: (session) => {
        this.playbackSession = session;
        this.#followTarget();
      },
      onActivate: (session, command) => void this.#activated(session, command),
      onDeactivate: () => {
        if (this.#audio && !this.#audio.paused) {
          void this.#audio.pause();
        }
      },
      onCommand: (command) => void this.#runCommand(command),
    };
    const link = fixture
      ? (await import("#preview")).fixturePlaybackLink(
          handlers,
          this.library.tracks.map(({ id }) => id as TrackId),
        )
      : new PlaybackConnect(this.client, handlers);
    this.#playbackConnect = link;
    link.start();
  }

  #stopPlaybackConnect() {
    this.#playbackConnect?.stop();
    this.#playbackConnect = null;
    this.#playbackConnectionId = null;
    this.playbackSession = null;
    this.playbackDevices = [];
    this.#followTarget();
  }

  /** Sends a command to the device that plays. */
  #remote(command: PlaybackCommand) {
    const connect = this.#playbackConnect;
    if (!connect) {
      return;
    }
    void connect.command(command).then((error) => {
      if (error === "offline") {
        this.error = msg`The playing device could not be reached.`;
      } else if (error) {
        this.error = msg`No device is playing.`;
      }
    });
  }

  /** Plays the account's playback on this page from where it stands, and claims it. */
  async #takeOver(play: boolean) {
    const state = this.playbackSession?.state;
    if (!state || !this.#playbackConnect) {
      await this.#toggleLocal(play);
      return;
    }
    const positionMs = playbackPositionMs(state, this.#playbackConnect.serverNow());
    this.#previousTarget = "local";
    this.#stopMirror();
    await this.#applyPlaybackState({ ...state, positionMs, playing: play });
    this.#playbackConnect.reportState(this.#playbackState(), true);
  }

  /** The hub made this page the player: take the session's playback, then run the command. */
  async #activated(session: PlaybackSession, command: PlaybackCommand | null) {
    const state = session.state;
    const connect = this.#playbackConnect;
    this.#stopMirror();
    this.#previousTarget = "local";
    // After a dropped connection this page still plays what the session holds: keep it.
    const resumed = command === null && state !== null && state.currentTrackId === this.current?.id;
    if (state && connect && !resumed) {
      await this.#applyPlaybackState({
        ...state,
        positionMs: playbackPositionMs(state, connect.serverNow()),
      });
    }
    this.volume = this.#localVolume;
    if (command) {
      await this.#runCommand(command);
    }
    this.#broadcastPlayback();
  }

  /** Shows the playing device's playback while another one plays, and this page's otherwise. */
  #followTarget() {
    const target = this.playbackTarget;
    if (target !== "local") {
      this.#mirror();
    } else if (this.#previousTarget !== "local") {
      // The other device stopped playing: this page shows its own playback again, paused where
      // the account's playback stood.
      this.#stopMirror();
      this.volume = this.#localVolume;
      const state = this.playbackSession?.state;
      if (state && this.#playbackConnect && !this.#isPlayer) {
        void this.#applyPlaybackState({
          ...state,
          positionMs: playbackPositionMs(state, this.#playbackConnect.serverNow()),
          playing: false,
        });
      }
    }
    this.#previousTarget = target;
  }

  #mirror() {
    const state = this.playbackSession?.state;
    const connect = this.#playbackConnect;
    if (this.#audio && !this.#audio.paused) {
      void this.#audio.pause();
    }
    this.volume = this.playbackRemoteDevice?.volume ?? this.volume;
    if (!state || !connect) {
      this.playing = false;
      this.#stopMirror();
      return;
    }
    if (state.currentTrackId !== this.current?.id) {
      this.current = this.library.tracks.find(({ id }) => id === state.currentTrackId) ?? null;
      this.#showCurrentText();
    }
    this.queue = this.tracksFor(state.queueIds);
    this.playing = state.playing;
    this.repeat = state.repeat;
    this.shuffle = state.shuffled;
    const tick = () => {
      const positionMs = playbackPositionMs(state, connect.serverNow());
      this.position = Math.min(positionMs / 1000, this.current?.duration ?? Infinity);
    };
    tick();
    this.#stopMirror();
    if (state.playing) {
      this.#mirrorTimer = setInterval(tick, 500);
    }
  }

  #stopMirror() {
    if (this.#mirrorTimer) {
      clearInterval(this.#mirrorTimer);
      this.#mirrorTimer = null;
    }
  }

  #playbackState(): PlaybackState {
    return {
      currentTrackId: (this.current?.id ?? null) as TrackId | null,
      queueIds: this.queue.slice(0, 10_000).map(({ id }) => id as TrackId),
      positionMs: Math.max(0, Math.round(this.position * 1000)),
      playing: this.playing,
      repeat: this.repeat,
      shuffled: this.shuffle,
    };
  }

  async #applyPlaybackState(state: PlaybackState) {
    this.#applyingRemotePlayback = true;
    try {
      this.queue = this.tracksFor(state.queueIds);
      this.current =
        this.library.tracks.find(({ id }) => id === state.currentTrackId) ?? this.queue[0] ?? null;
      this.#showCurrentText();
      this.position = state.positionMs / 1000;
      this.repeat = state.repeat;
      this.shuffle = state.shuffled;
      this.playing = state.playing;
      if (this.#audio) {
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
      this.#updateMediaSession();
    } finally {
      this.#applyingRemotePlayback = false;
    }
  }

  /**
   * Tells the other devices what this page plays. A page that is not the player speaks only when
   * it starts playing by itself, which makes it the player.
   */
  #broadcastPlayback() {
    const connect = this.#playbackConnect;
    if (!connect || this.#applyingRemotePlayback || this.playbackTarget === "remote") {
      return;
    }
    if (!this.#isPlayer && !this.playing) {
      return;
    }
    this.#lastPositionReport = Date.now();
    connect.reportState(this.#playbackState(), !this.#isPlayer);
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

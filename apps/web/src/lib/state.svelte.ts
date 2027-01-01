import { browser } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Job } from "@streamist/client";
import type { Session } from "@streamist/core/api";
import type { PublicJobSummary } from "@streamist/core/ingest";
import type { Profile, User } from "@streamist/core/library";
import { DEFAULT_LOCALE } from "@streamist/core/locale";
import type { PlaybackSummary } from "@streamist/core/playback";
import type { ClientNotice } from "@streamist/player/connect";
import { getContext, setContext, untrack } from "svelte";

import type { AppPlatform } from "#lib/about/app-download.ts";
import { AppUpdate, isServerOlder } from "#lib/about/app-update.svelte.ts";
import {
  ApiRequestError,
  flushLibraryCommands,
  followLibrary,
  forgetLibraryCopy,
  getJobs,
  getSession,
  getSystemReadiness,
  rememberSession,
  watchSignIn,
} from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { errorMessage, type UiMessage } from "#lib/i18n.ts";
import { LibraryState } from "#lib/library/library-state.svelte.ts";
import type { LayoutRouteData } from "#lib/library/route-data.ts";
import { Followers } from "#lib/loading/followers.ts";
import { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { WIDE_PLAYER_QUERY } from "#lib/playback/full-player.ts";
import { PlayerState } from "#lib/playback/player/player-state.svelte.ts";
import { readinessInterval } from "#lib/readiness-interval.ts";
import { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import { getProfiles, selectProfile } from "#lib/settings/settings.ts";
import { ShortcutState } from "#lib/shell/shortcut-state.svelte.ts";
import { UnsavedChanges } from "#lib/ui/edit-draft.svelte.ts";
import { FileUploads } from "#lib/upload/file-uploads.svelte.ts";
import { ImportState } from "#lib/upload/import-state.svelte.ts";
import { mergeJobPage } from "#lib/upload/job-refresh.ts";
import { UploadQueue } from "#lib/upload/upload-queue.svelte.ts";
import { openProfile, pageOutdated, platform } from "#platform/client";

/** Initial delay before pulling after a hub change notice; doubles while notices continue arriving. */
const NOTICE_PAUSE_MS = 2_000;

const MAX_NOTICE_PAUSE_MS = 30_000;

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

/**
 * Root application state for a single account/profile scope. Created by the root layout and
 * provided via `useApp()`; switching accounts or profiles creates a new scope rather than mutating
 * this instance in place.
 *
 * Manages session, profiles, and sync, delegating library data, offline storage, and playback to
 * `library`, `offline`, and `player`.
 */
export class AppState {
  readonly client: ClientContext;
  readonly device: DeviceSettingsState;
  readonly library: LibraryState = new LibraryState(this);
  /** Answers about the account besides its library, such as its settings, to read again on changes. */
  readonly account = new Followers();
  readonly offline: OfflineState = new OfflineState(this);
  readonly player: PlayerState = new PlayerState(this);
  readonly shortcuts: ShortcutState;
  readonly imports: ImportState;
  readonly uploads: UploadQueue = new UploadQueue(this);
  /** Active image and attachment uploads for library items. */
  readonly files: FileUploads = new FileUploads(this);
  readonly update: AppUpdate = new AppUpdate(() => this.#refreshServerVersion());
  readonly unsaved: UnsavedChanges = new UnsavedChanges();

  user = $state<User | null>(null);
  /** Whether the signed-in account is the instance owner and can manage members. */
  instanceOwner = $state(false);
  profiles = $state<Profile[]>([]);
  activeProfileId = $state<string | null>(null);
  /** Server release version, when reported by the session endpoint. */
  serverVersion = $state<string>();
  /** Time zone used by SSR for date formatting; see `dateDisplay`. */
  timeZone = $state("UTC");
  /** Whether SSR should render the wide Now Playing layout based on the viewport cookie. */
  wideScreen = false;
  /**
   * Native app that the browser can offer for download, or null if its OS has none. Always null in
   * the native apps; use `target` from `#platform/target` for the platform the client runs on.
   */
  downloadableApp = $state<AppPlatform | null>(null);
  /** Initial playback summary from the hub during SSR, used until the client connects. */
  renderedPlayback = $state.raw<{
    summary: PlaybackSummary;
    /** Profile ID associated with `summary`. */
    profileId: string | null;
  } | null>(null);
  loaded = $state(false);
  error = $state<UiMessage | null>(null);
  jobsNextCursor = $state<string | null>(null);
  jobsHaveMore = $state(false);
  online = $state(browser ? navigator.onLine : true);
  mediaTransformAvailable = $state(false);
  /** Server-provided reason when media conversion is unavailable. */
  mediaTransformMessage = $state<UiMessage | null>(null);
  collectionViewTransitionTarget = $state<string | null>(null);
  /** Most recent search query, restored when navigating back to the search page without a query. */
  lastSearch = $state("");
  /** Counter incremented on each hub job-change notification to trigger job list refreshes. */
  jobsNotices = $state(0);

  #initialising: Promise<void> | null = null;
  #countFormat = $derived(new Intl.NumberFormat(this.user?.locale ?? DEFAULT_LOCALE));
  /** Count of mounted views that display media-conversion readiness (e.g. the import page). */
  #readinessWatchers = $state(0);
  /** Whether readiness has been fetched on the client, preventing stale SSR seeds from overwriting it. */
  #readinessKnown = false;
  /** Number of consecutive readiness checks that returned a server error. */
  #readinessRefusals = $state(0);
  #jobsLoaded = false;
  #visible = $state(true);
  /** Highest library revision received via hub notice not yet pulled, or Infinity if unknown. */
  #libraryNotice: number | null = null;
  #libraryPull: Promise<void> | null = null;
  /** Number of times the account was read again, to show only the last answer. */
  #accountReads = 0;
  #serverVersionRead: Promise<void> | null = null;

  /**
   * Whether readiness should be polled periodically. Otherwise it is checked on startup, on tab
   * visibility restore, and before uploads.
   */
  get #readinessPolling(): boolean {
    return (
      !this.mediaTransformAvailable ||
      !this.online ||
      this.uploads.awaitingCommit ||
      this.#readinessWatchers > 0
    );
  }

  get #readinessInterval(): number {
    return readinessInterval({
      online: this.online,
      waiting: !this.mediaTransformAvailable || this.uploads.awaitingCommit,
      refusals: this.#readinessRefusals,
    });
  }

  constructor(client: ClientContext) {
    this.client = client;
    client.signedInUser = () => this.user?.id ?? null;
    this.device = new DeviceSettingsState(client);
    this.shortcuts = new ShortcutState(this.device);
    this.imports = new ImportState(client, this.device);
    this.activeProfileId = client.profile;
  }

  get activeProfile(): Profile | null {
    return this.profiles.find(({ id }) => id === this.activeProfileId) ?? null;
  }

  get ownerProfile(): Profile | null {
    return this.profiles.find(({ kind }) => kind === "owner") ?? null;
  }

  /** Whether tracks can currently be saved offline (browsers must be online to fetch related metadata). */
  get canSaveOffline(): boolean {
    return platform !== "web" || this.online;
  }

  /** Whether files can currently be exported (requires the server to generate download links, including on native apps). */
  get canExport(): boolean {
    return this.online;
  }

  /** Whether library edits are currently allowed (browsers require an online connection). */
  get canEditLibrary(): boolean {
    return this.canManageLibrary && (platform !== "web" || this.online);
  }

  get canManageLibrary(): boolean {
    return this.activeProfile?.kind !== "managed";
  }

  /** Whether the server is older than the available app update, and should be updated first. */
  get serverBehindUpdate(): boolean {
    const { available } = this.update;
    return (
      available !== null &&
      this.serverVersion !== undefined &&
      isServerOlder(this.serverVersion, available.version)
    );
  }

  /** Whether the server has a newer release than this page, which loading the page again opens. */
  get pageOutdated(): boolean {
    return this.loaded && pageOutdated();
  }

  /** Why loading the page again has to wait, as it would fail or lose something. */
  get reloadBlocker(): "offline" | "uploading" | "unsent" | "editing" | null {
    if (!this.online) {
      return "offline";
    }
    if (this.imports.isUploading) {
      return "uploading";
    }
    if (this.files.unsent) {
      return "unsent";
    }
    return this.unsaved.draft ? "editing" : null;
  }

  /** Whether the page can be loaded again without the user noticing more than that. */
  get canReload(): boolean {
    return this.reloadBlocker === null && !this.player.playsHere;
  }

  formatCount(value: number): string {
    return this.#countFormat.format(value);
  }

  /**
   * Hydrates state from SSR/route data so server and client render identically, while preserving
   * newer client-side state.
   */
  seed(data: LayoutRouteData): void {
    const { session, profiles, librarySnapshot, playback } = data;
    if (session && !this.user) {
      this.user = session.user;
      this.instanceOwner = session.instanceOwner;
    }
    if (profiles && this.profiles.length === 0) {
      this.profiles = profiles.profiles;
      this.activeProfileId = profiles.activeProfileId;
    }
    this.serverVersion = session?.serverVersion;
    this.timeZone = data.timeZone;
    this.renderedPlayback = playback
      ? {
          summary: playback,
          profileId: librarySnapshot?.profileId ?? null,
        }
      : null;
    if (librarySnapshot) {
      this.library.seed(librarySnapshot.entities, librarySnapshot);
    }
    this.wideScreen = data.wideScreen ?? false;
    this.downloadableApp = data.downloadableApp ?? null;
    if (data.settings) {
      this.device.seed(data.settings, data.defaultDeviceName ?? "");
    }
    // Seed player after library so it can resolve tracks unless the player payload included them.
    this.player.seed(data.player, data.deviceId ?? null);
  }

  /** Starts browser-only initialization using the initial route data. */
  initialise(data: LayoutRouteData): Promise<void> {
    return (this.#initialising ??= this.#start(data));
  }

  async #start({ session: initialSession, disconnected = false }: LayoutRouteData) {
    if (!browser) {
      return;
    }

    const { library, player } = this;
    this.device.start();
    void this.update.start();
    library.status = "loading";
    // `navigator.onLine` stays true behind a VPN, and requests may then hang instead of failing. Show
    // what is saved at once; the readiness checks notice when the server is reachable.
    this.online = navigator.onLine && !disconnected;
    await player.start();
    window.addEventListener("online", () => {
      this.online = true;
      if (this.user) {
        void this.#trySync();
        void this.refreshMediaReadiness();
        void this.player.sendHistory();
      }
    });
    window.addEventListener("offline", () => {
      this.#disconnected();
    });
    // Persist browser time zone in a cookie so SSR formats dates identically to hydration.
    writePageCookie(pageCookies.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    const wide = matchMedia(WIDE_PLAYER_QUERY);
    const tellWide = () => {
      writePageCookie(pageCookies.wide, String(wide.matches));
    };
    tellWide();
    wide.addEventListener("change", tellWide);
    this.#visible = document.visibilityState === "visible";
    document.addEventListener("visibilitychange", () => {
      this.#visible = document.visibilityState === "visible";
      if (this.#visible && this.user) {
        void this.refreshMediaReadiness();
      }
    });
    // Whoever was told to update the server first may come back from doing so. A window that was only
    // covered by another gets the focus without a change of visibility.
    const returned = () => {
      if (this.#visible && this.serverBehindUpdate) {
        void this.#refreshServerVersion();
      }
    };
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("focus", returned);
    $effect.root(() => {
      $effect(() => {
        const timer =
          this.user && this.#visible && this.#readinessPolling
            ? setInterval(() => void this.refreshMediaReadiness(), this.#readinessInterval)
            : undefined;
        return () => {
          clearInterval(timer);
        };
      });
    });
    try {
      const session = initialSession ?? (await getSession(this.client));
      if (!session) {
        return;
      }
      this.#showSession(session);
      if (this.client.choosesProfile) {
        watchSignIn(this.client, session.user.id, () => {
          // Not after signing out here, which leaves for the sign-in page.
          if (this.user) {
            location.reload();
          }
        });
      } else {
        // When the URL determines the profile, initialize offline playback before any network request.
        await this.offline.start(session.user.id);
      }
      const profileData =
        this.activeProfileId && this.profiles.length
          ? {
              profiles: this.profiles,
              activeProfileId: this.activeProfileId,
            }
          : await getProfiles(this.client);
      localStorage.setItem(this.client.key("streamist:profiles"), JSON.stringify(profileData));
      this.profiles = profileData.profiles;
      this.activeProfileId = profileData.activeProfileId;
      this.client.chooseProfile(profileData.activeProfileId);
      if (this.client.choosesProfile) {
        // Initialize offline store before player restore so restored tracks can play from local files.
        await this.offline.start(session.user.id);
      }
      void this.refreshMediaReadiness();
      if (this.canManageLibrary) {
        this.uploads.start().catch((error: unknown) => {
          console.error("Earlier uploads are unavailable", error);
        });
      }
      await library.open();
      this.loaded = true;
      await library.reload();
      await player.restore();
      void player.connect();
      void this.#trySync();
    } catch (error) {
      library.fail();
      player.restoreFailed();
      this.error = errorMessage(error, msg`Unable to load library`);
      throw error;
    } finally {
      this.loaded = true;
    }
  }

  /**
   * Flushes queued commands and syncs the library with the server. While offline, displays the
   * locally cached library with pending commands applied.
   */
  async sync() {
    if (!this.user) {
      return;
    }
    try {
      await flushLibraryCommands(this.client, this.user.id);
      await followLibrary(this.client, this.user.id);
      this.online = navigator.onLine;
    } catch (error) {
      if (!(error instanceof TypeError)) {
        // A rejected command was dropped from the queue; reload to clear its optimistic UI state.
        await this.library.reload();
        throw error;
      }
      this.#disconnected();
    }
    await this.library.reload();
    if (this.online) {
      await this.offline.update();
    }
    await this.refreshJobs();
  }

  /** Switches to locally cached data when the server is unreachable. */
  #disconnected(): void {
    this.online = false;
    void this.library.saved.load();
  }

  /** Handles a failed library fetch from a page or dialog. */
  readFailed(error: unknown): void {
    if (error instanceof TypeError) {
      this.#disconnected();
    } else {
      this.error = errorMessage(error, msg`Unable to load library`);
    }
  }

  /**
   * Re-fetches all cached library metadata from the server. Offline audio files are preserved.
   */
  async reloadLibraryFromServer(): Promise<void> {
    if (!this.user) {
      return;
    }
    await flushLibraryCommands(this.client, this.user.id);
    if (platform !== "web") {
      await forgetLibraryCopy(this.client);
      await followLibrary(this.client, this.user.id);
    }
    await this.library.reload();
    this.library.readAgain();
    await this.offline.update({
      force: true,
    });
    await this.refreshJobs();
  }

  async switchProfile(profileId: string): Promise<void> {
    if (!this.profiles.some(({ id }) => id === profileId) || profileId === this.activeProfileId) {
      return;
    }
    const profile = this.profiles.find(({ id }) => id === profileId)!;
    if (this.client.choosesProfile) {
      // In browser mode the server tracks the active profile in the session cookie.
      await selectProfile(this.client, profileId);
      this.client.chooseProfile(profileId);
    }
    // Switching profiles changes scope, so perform a full navigation to the new profile URL.
    location.assign(await openProfile(this.client, profile.kind === "owner" ? null : profileId));
  }

  syncInBackground(): void {
    void this.#trySync();
  }

  async #trySync() {
    try {
      await this.sync();
      this.error = null;
    } catch (error) {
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
    const library = this.library;
    const previous = new Map(library.jobs.map((job) => [job.id, job.status]));
    const jobs = result.jobs.map(jobView);
    const merged = mergeJobPage(library.jobs, jobs, result.page.hasMore);
    library.jobs = merged;
    this.#jobsLoaded = true;
    if (merged.length === jobs.length) {
      this.jobsNextCursor = result.page.nextCursor;
      this.jobsHaveMore = result.page.hasMore;
    }
    const completed = jobs.some(
      (job) =>
        ["queued", "running"].includes(previous.get(job.id) ?? "") &&
        !["queued", "running"].includes(job.status),
    );
    if (completed) {
      await followLibrary(this.client, this.user.id);
      await library.reload();
      library.jobs = merged;
    }
  }

  async loadMoreJobs() {
    if (!this.user || !this.online || !this.jobsNextCursor) {
      return;
    }
    const result = await getJobs(this.client, { cursor: this.jobsNextCursor, limit: 30 });
    const existing = new Set(this.library.jobs.map(({ id }) => id));
    this.library.jobs.push(...result.jobs.filter(({ id }) => !existing.has(id)).map(jobView));
    this.jobsNextCursor = result.page.nextCursor;
    this.jobsHaveMore = result.page.hasMore;
  }

  async refreshMediaReadiness(): Promise<boolean> {
    if (!this.user) {
      return this.mediaTransformAvailable;
    }
    try {
      const readiness = await getSystemReadiness(this.client);
      this.mediaTransformAvailable = readiness.capabilities.mediaTransform.available;
      this.mediaTransformMessage = readiness.capabilities.mediaTransform.message;
      this.#readinessKnown = true;
      this.#readinessRefusals = 0;
      void this.uploads.commitUploaded();
      if (!this.online && navigator.onLine) {
        // The server is reachable again even if the browser did not fire an online event.
        await this.#trySync();
      }
    } catch (error) {
      if (!(error instanceof TypeError)) {
        this.#readinessRefusals += 1;
      }
      if (error instanceof ApiRequestError && error.status === 429) {
        // Rate-limit responses do not indicate that media conversion itself is unavailable.
        return this.mediaTransformAvailable;
      }
      this.mediaTransformAvailable = false;
      this.mediaTransformMessage = msg`Media processing status could not be confirmed.`;
    }
    return this.mediaTransformAvailable;
  }

  /** Reads again what the hub says has changed on the server. */
  noticed(notice: ClientNotice): void {
    switch (notice.type) {
      case "library":
        this.#libraryChanged(notice.revision);
        return;
      case "jobs":
        this.jobsNotices += 1;
        return;
      case "account":
        void this.#accountChanged();
        return;
      default:
        notice satisfies never;
    }
  }

  #showSession(session: Session): void {
    this.user = session.user;
    this.instanceOwner = session.instanceOwner;
    this.serverVersion = session.serverVersion;
    rememberSession(this.client, session);
  }

  /** Reads the server's version again. Keeps the known one while the server cannot be reached. */
  #refreshServerVersion(): Promise<void> {
    return (this.#serverVersionRead ??= this.#readServerVersion().finally(() => {
      this.#serverVersionRead = null;
    }));
  }

  async #readServerVersion(): Promise<void> {
    if (!this.user) {
      return;
    }
    try {
      const session = await getSession(this.client);
      if (session && this.user) {
        this.serverVersion = session.serverVersion;
      }
    } catch (error) {
      console.warn("Could not read the version of the server", error);
    }
  }

  async refreshProfiles(): Promise<void> {
    this.profiles = (await getProfiles(this.client)).profiles;
  }

  /** Reads the account and its profiles again, and what pages show of it. */
  async #accountChanged(): Promise<void> {
    if (!this.user || !this.loaded) {
      return;
    }
    this.account.changed();
    this.#accountReads += 1;
    const read = this.#accountReads;
    try {
      const [session, { profiles }] = await Promise.all([
        getSession(this.client),
        getProfiles(this.client),
      ]);
      if (!session || !this.user || read !== this.#accountReads) {
        return;
      }
      this.#showSession(session);
      this.profiles = profiles;
      if (!this.activeProfile && this.ownerProfile) {
        // The profile in use was deleted, which leaves nothing to show in it.
        await this.switchProfile(this.ownerProfile.id);
      }
    } catch {
      // The next notice or reconnection tries again.
    }
  }

  /** Whether the account hub connection is active and delivering job-change push notifications. */
  get jobsNotified(): boolean {
    return this.player.hub.accountConnection === "connected";
  }

  /**
   * Schedules a sync pull in response to a remote library change notice. Ignores revisions already
   * shown and coalesces rapid notices with exponential backoff.
   */
  #libraryChanged(revision: number | null): void {
    this.#libraryNotice = Math.max(this.#libraryNotice ?? -1, revision ?? Infinity);
    if (!this.#libraryPull) {
      this.#libraryPull = this.#pullNoticed().finally(() => {
        this.#libraryPull = null;
      });
    }
  }

  async #pullNoticed(): Promise<void> {
    let pause = NOTICE_PAUSE_MS;
    while (this.#libraryNotice !== null) {
      const revision = this.#libraryNotice;
      this.#libraryNotice = null;
      const user = this.user;
      if (!user || !this.loaded) {
        return;
      }
      // Another tab may have already persisted the revision, so compare against this tab's displayed revision.
      const shown = this.library.revision;
      if (revision <= shown) {
        continue;
      }
      try {
        await followLibrary(this.client, user.id);
        await this.library.reload();
        if (this.library.revision !== shown) {
          await this.offline.update();
          await this.refreshJobs();
        }
      } catch {
        // Ignore transient sync errors; the next notice, reconnection, or manual sync will retry.
      }
      const milliseconds = pause;
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
      pause = Math.min(pause * 2, MAX_NOTICE_PAUSE_MS);
    }
  }

  /**
   * Seeds initial import jobs and media readiness from SSR data unless the client has already
   * fetched fresher values.
   */
  seedImports(
    overview: {
      jobs: Awaited<ReturnType<typeof getJobs>>;
      mediaTransform: {
        available: boolean;
        message: string | null;
      };
    } | null,
  ): void {
    if (!overview) {
      return;
    }
    if (!this.#jobsLoaded) {
      this.library.jobs = overview.jobs.jobs.map(jobView);
      this.jobsNextCursor = overview.jobs.page.nextCursor;
      this.jobsHaveMore = overview.jobs.page.hasMore;
    }
    if (!this.#readinessKnown) {
      this.mediaTransformAvailable = overview.mediaTransform.available;
      this.mediaTransformMessage = overview.mediaTransform.message;
    }
  }

  /** Subscribes a view to media-readiness polling and returns an unsubscribe function. */
  watchReadiness(): () => void {
    // Called inside a reactive $effect; untrack to avoid re-triggering the effect on every refresh.
    untrack(() => {
      this.#readinessWatchers += 1;
      void this.refreshMediaReadiness();
    });
    return () => {
      untrack(() => {
        this.#readinessWatchers -= 1;
      });
    };
  }

  clearSession() {
    this.player.clear();
    this.offline.stop();
    this.library.clear();
    this.user = null;
    this.instanceOwner = false;
  }

  dismissError() {
    this.error = null;
  }
}

function jobView(job: PublicJobSummary): Job {
  return {
    id: String(job.id),
    filename: job.firstFilename ?? job.label,
    convertsLocally: job.executor === "local",
    otherFiles: job.firstFilename ? Math.max(0, job.fileCount - 1) : 0,
    status: job.status,
    progress: job.progress.percent,
    // Kept as ISO timestamp and formatted at render time in the viewer's time zone.
    createdAt: job.requestedAt,
    detail: job.status.replaceAll("_", " "),
  };
}

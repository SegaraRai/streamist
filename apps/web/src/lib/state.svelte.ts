import { browser } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Job } from "@streamist/client";
import type { PublicJobSummary } from "@streamist/core/ingest";
import type { Profile, User } from "@streamist/core/library";
import { DEFAULT_LOCALE } from "@streamist/core/locale";
import type { PlaybackSummary } from "@streamist/core/playback";
import { getContext, setContext, untrack } from "svelte";

import { AppUpdate } from "#lib/about/app-update.svelte.ts";
import {
  ApiRequestError,
  cacheLibrarySnapshot,
  flushLibraryCommands,
  getJobs,
  getSession,
  getSystemReadiness,
  loadSnapshot,
  pullChanges,
  refreshSnapshot,
  rememberSession,
  savedLibraryIsCurrent,
  savedLibraryRevision,
} from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { errorMessage, type UiMessage } from "#lib/i18n.ts";
import { LibraryState } from "#lib/library/library-state.svelte.ts";
import type { LayoutRouteData } from "#lib/library/route-data.ts";
import { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { WIDE_PLAYER_QUERY } from "#lib/playback/full-player.ts";
import { PlayerState } from "#lib/playback/player/player-state.svelte.ts";
import { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import { getProfiles, selectProfile } from "#lib/settings/settings.ts";
import { ShortcutState } from "#lib/shell/shortcut-state.svelte.ts";
import { FileUploads } from "#lib/upload/file-uploads.svelte.ts";
import { ImportState } from "#lib/upload/import-state.svelte.ts";
import { mergeJobPage } from "#lib/upload/job-refresh.ts";
import { UploadQueue } from "#lib/upload/upload-queue.svelte.ts";
import { openProfile } from "#platform/client";

/** The wait after a noticed change is pulled, doubled while more keep coming. */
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
 * The signed-in app of one scope. The root layout creates it for the page's client context and
 * passes it down with `useApp()`; it never changes account or profile in place.
 *
 * It holds the session, profiles and sync; the library, the music saved offline and the
 * player live in `library`, `offline` and `player`.
 */
export class AppState {
  readonly client: ClientContext;
  readonly device: DeviceSettingsState;
  readonly library: LibraryState = new LibraryState(this);
  readonly offline: OfflineState = new OfflineState(this);
  readonly player: PlayerState = new PlayerState(this);
  readonly shortcuts: ShortcutState;
  readonly imports: ImportState;
  readonly uploads: UploadQueue = new UploadQueue(this);
  /** The images and attachments being added to items of the library. */
  readonly files: FileUploads = new FileUploads(this);
  readonly update: AppUpdate = new AppUpdate();

  user = $state<User | null>(null);
  /** Whether the signed-in account owns the instance and so manages its members. */
  instanceOwner = $state(false);
  profiles = $state<Profile[]>([]);
  activeProfileId = $state<string | null>(null);
  /** The server's release, when it says. */
  serverVersion = $state<string>();
  /** The time zone the server renders dates in; see `dateDisplay`. */
  timeZone = $state("UTC");
  /** Whether the server renders Now Playing for a wide screen, as this browser's was last. */
  wideScreen = false;
  /** What the profile's playback hub said when the page was read, until this page joins it. */
  renderedPlayback = $state.raw<{
    summary: PlaybackSummary;
    /** The profile whose hub it was. */
    profileId: string | null;
  } | null>(null);
  loaded = $state(false);
  error = $state<UiMessage | null>(null);
  jobsNextCursor = $state<string | null>(null);
  jobsHaveMore = $state(false);
  online = $state(true);
  mediaTransformAvailable = $state(false);
  /** Why the server cannot convert media now, when it says. */
  mediaTransformMessage = $state<UiMessage | null>(null);
  collectionViewTransitionTarget = $state<string | null>(null);
  /** What was searched last, which the search page shows again when it opens without a query. */
  lastSearch = $state("");
  /** How many times the hub said the imports moved on; screens that show them read them again. */
  jobsNotices = $state(0);

  #initialising: Promise<void> | null = null;
  #countFormat = $derived(new Intl.NumberFormat(this.user?.locale ?? DEFAULT_LOCALE));
  /** Open screens that show whether the server converts media, such as the import screen. */
  #readinessWatchers = $state(0);
  /** Whether the readiness or the jobs were read on this page, which a seed must not replace. */
  #readinessKnown = false;
  /** Readiness requests in a row that failed, which space out the next ones. */
  #readinessFailures = $state(0);
  #jobsLoaded = false;
  #visible = $state(true);
  /** The highest library revision heard of and not yet pulled; Infinity when unknown. */
  #libraryNotice: number | null = null;
  #libraryPull: Promise<void> | null = null;

  /**
   * Whether the server's readiness is worth asking for again and again. Otherwise it is asked at
   * start, when the page comes back and before media is uploaded.
   */
  get #readinessPolling(): boolean {
    return (
      !this.mediaTransformAvailable ||
      !this.online ||
      this.uploads.awaitingCommit ||
      this.#readinessWatchers > 0
    );
  }

  /** Often while something waits for the server to convert media, and less often when it fails. */
  get #readinessInterval(): number {
    const waiting = !this.mediaTransformAvailable || !this.online || this.uploads.awaitingCommit;
    return Math.max(
      waiting ? 15_000 : 60_000,
      Math.min(15_000 * 2 ** this.#readinessFailures, 300_000),
    );
  }

  constructor(client: ClientContext) {
    this.client = client;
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

  get canManageLibrary(): boolean {
    return this.activeProfile?.kind !== "managed";
  }

  formatCount(value: number): string {
    return this.#countFormat.format(value);
  }

  /**
   * Takes what the page came with, on the server and in the browser alike, so that both render
   * the same from this state. What this page has learned by itself since is kept.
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
      this.library.seed(librarySnapshot.entities, librarySnapshot.part);
    }
    this.wideScreen = data.wideScreen ?? false;
    if (data.settings) {
      this.device.seed(data.settings, data.defaultDeviceName ?? "");
    }
    // After the library, which has the tracks that play unless they came with the player.
    this.player.seed(data.player, data.deviceId ?? null);
  }

  /** Starts what only a browser does, from the data the page was seeded with. */
  initialise(data: LayoutRouteData): Promise<void> {
    return (this.#initialising ??= this.#start(data));
  }

  async #start({ session: initialSession, librarySnapshot: initialLibrary }: LayoutRouteData) {
    if (!browser) {
      return;
    }

    const { library, player } = this;
    this.device.start();
    void this.update.start();
    library.status = "loading";
    this.online = navigator.onLine;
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
      this.online = false;
    });
    // The server renders dates in this time zone, so that they read as they will once hydrated.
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
      this.user = session.user;
      this.instanceOwner = session.instanceOwner;
      rememberSession(this.client, session);
      if (!this.client.choosesProfile) {
        // Where the URL names the profile, saved music plays before the server is asked anything.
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
        // Before the player, which plays the saved file of the track it restores.
        await this.offline.start(session.user.id);
      }
      void this.refreshMediaReadiness();
      if (this.canManageLibrary) {
        this.uploads.start().catch((error: unknown) => {
          console.error("Earlier uploads are unavailable", error);
        });
      }
      const policyRevision = this.activeProfile?.policyRevision ?? null;
      if (
        initialLibrary &&
        !initialLibrary.part &&
        (!initialLibrary.profileId || initialLibrary.profileId === this.activeProfileId)
      ) {
        library.load(initialLibrary.entities, "network");
        await player.restore();
        void player.connect();
        void cacheLibrarySnapshot(this.client, session.user.id, initialLibrary, policyRevision)
          .then(async () => {
            // Changes that are still to be sent show at once, however long the server takes.
            await library.reload();
            await this.#trySync();
          })
          .catch((error: unknown) => {
            this.error = errorMessage(error, msg`Unable to load library`);
          });
        return;
      }
      // The page came with what it shows of a large library. The rest is on this device already,
      // and the changes since follow, or it is read whole.
      if (
        policyRevision !== null &&
        (await savedLibraryIsCurrent(this.client, session.user.id, policyRevision))
      ) {
        // Not the older library first, where the page already shows what changed since.
        const saved = await savedLibraryRevision(this.client, session.user.id);
        if (saved < (initialLibrary?.revision ?? 0)) {
          await pullChanges(this.client, session.user.id);
        }
        await library.reload();
      } else {
        const result = await loadSnapshot(this.client, session.user.id, policyRevision);
        library.load(result.entities, result.source);
      }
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
   * Sends the queued changes and shows the library as it is now. Without a connection it shows
   * the library saved on this device, with those changes still queued.
   */
  async sync() {
    if (!this.user) {
      return;
    }
    try {
      await flushLibraryCommands(this.client, this.user.id);
      await pullChanges(this.client, this.user.id);
      this.online = navigator.onLine;
    } catch (error) {
      if (!(error instanceof TypeError)) {
        // A refused change is no longer queued and must not stay on screen.
        await this.library.reload();
        throw error;
      }
      this.online = false;
    }
    await this.library.reload();
    if (this.online) {
      await this.offline.update();
    }
    await this.refreshJobs();
  }

  /**
   * Fetches a fresh full snapshot from the server and atomically replaces the cached library on
   * this device. If the network request fails, existing cached data remains intact.
   * Offline audio files remain untouched.
   */
  async reloadLibraryFromServer(): Promise<void> {
    if (!this.user) {
      return;
    }
    const userId = this.user.id;
    await flushLibraryCommands(this.client, userId);
    const policyRevision = this.activeProfile?.policyRevision ?? null;
    const result = await refreshSnapshot(this.client, userId, policyRevision);
    this.library.load(result.entities, result.source);
    await this.library.reload();
    if (this.online) {
      await this.offline.update();
    }
    await this.refreshJobs();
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
      await pullChanges(this.client, this.user.id);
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
      this.#readinessFailures = 0;
      void this.uploads.commitUploaded();
      if (!this.online && navigator.onLine) {
        // The server answers again, which the browser's own event does not tell.
        await this.#trySync();
      }
    } catch (error) {
      this.#readinessFailures += 1;
      if (error instanceof ApiRequestError && error.status === 429) {
        // The server refused to answer, which says nothing about the conversion.
        return this.mediaTransformAvailable;
      }
      this.mediaTransformAvailable = false;
      this.mediaTransformMessage = msg`Media processing status could not be confirmed.`;
    }
    return this.mediaTransformAvailable;
  }

  /** The hub said the account's imports moved on. */
  jobsChanged(): void {
    this.jobsNotices += 1;
  }

  /** Whether the hub tells this page when the imports move on, so it need not keep asking. */
  get jobsNotified(): boolean {
    return this.player.hub.accountConnection === "connected";
  }

  /**
   * Pulls a change that another device or page made. A notice of a revision this page already
   * has, such as of its own change, needs nothing. Notices that keep coming, as an import on
   * another device sends them, are pulled together, less and less often.
   */
  libraryChanged(revision: number | null): void {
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
      try {
        if (revision <= (await savedLibraryRevision(this.client, user.id))) {
          continue;
        }
        if (await pullChanges(this.client, user.id)) {
          await this.library.reload();
          await this.offline.update();
          await this.refreshJobs();
        }
      } catch {
        // The next notice, reconnection or sync pulls it.
      }
      const milliseconds = pause;
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
      pause = Math.min(pause * 2, MAX_NOTICE_PAUSE_MS);
    }
  }

  /**
   * Shows the imports and readiness that the server read for the first render, unless this page
   * has read its own since.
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

  /** Keeps the readiness current while a screen shows it. Returns the function that stops. */
  watchReadiness(): () => void {
    // Called from a screen's effect: reading the count or the readiness here must not make that
    // effect depend on them, or each refresh would start it again.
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
    // Formatted where it is shown, in the viewer's time zone.
    createdAt: job.requestedAt,
    detail: job.status.replaceAll("_", " "),
  };
}

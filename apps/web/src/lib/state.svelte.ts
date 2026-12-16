import { browser, dev } from "$app/env";
import { msg } from "@lingui/core/macro";
import type { Profile, PublicLibraryEntity, Session, User } from "@streamist/core";
import { getContext, setContext } from "svelte";

import {
  cacheLibrarySnapshot,
  fixturesEnabled,
  flushLibraryCommands,
  getJobs,
  getSession,
  getSystemReadiness,
  loadSnapshot,
  pullChanges,
  rememberSession,
} from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { errorMessage, type UiMessage } from "#lib/i18n.ts";
import { getAppData } from "#lib/library/app-data.remote.ts";
import { LibraryState } from "#lib/library/library-state.svelte.ts";
import { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { PlayerState } from "#lib/playback/player-state.svelte.ts";
import type { FixtureProfileId } from "#lib/profiles/fixtures.ts";
import { getProfiles, selectProfile } from "#lib/settings/settings.ts";
import { ShortcutState } from "#lib/shell/shortcut-state.svelte.ts";
import type { Job } from "#lib/types.ts";
import { ImportState } from "#lib/upload/import-state.svelte.ts";
import { mergeJobPage } from "#lib/upload/job-refresh.ts";
import { UploadQueue } from "#lib/upload/upload-queue.svelte.ts";
import { openProfile } from "#platform/client";

type JobRecord = Awaited<ReturnType<typeof getJobs>>["jobs"][number];

function jobView(job: JobRecord): Job {
  return {
    id: String(job.id),
    // Older servers send only the label, in English.
    filename: job.firstFilename ?? job.label,
    convertsLocally: job.executor === "local",
    otherFiles: job.firstFilename ? Math.max(0, (job.fileCount ?? 1) - 1) : 0,
    status: job.status,
    progress: job.progress.percent,
    createdAt: new Date(job.requestedAt).toLocaleString(),
    detail: job.status.replaceAll("_", " "),
  };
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
  readonly library: LibraryState = new LibraryState(this);
  readonly offline: OfflineState = new OfflineState(this);
  readonly player: PlayerState = new PlayerState(this);
  readonly shortcuts: ShortcutState = new ShortcutState();
  readonly imports: ImportState;
  readonly uploads: UploadQueue = new UploadQueue(this);

  user = $state<User | null>(null);
  /** Whether the signed-in account owns the instance and so manages its members. */
  instanceOwner = $state(false);
  profiles = $state<Profile[]>([]);
  activeProfileId = $state<string | null>(null);
  loaded = $state(false);
  error = $state<UiMessage | null>(null);
  jobsNextCursor = $state<string | null>(null);
  jobsHaveMore = $state(false);
  fixtureProfile = $state<FixtureProfileId>("standard");
  online = $state(true);
  mediaTransformAvailable = $state(fixturesEnabled);
  collectionViewTransitionTarget = $state<string | null>(null);

  #countFormat = $derived(new Intl.NumberFormat(this.user?.locale ?? "en"));
  #initialising: Promise<void> | null = null;
  #readinessTimer: ReturnType<typeof setInterval> | null = null;

  constructor(client: ClientContext) {
    this.client = client;
    this.imports = new ImportState(client);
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

  seedSession(session: Session | null) {
    if (browser && session && !this.user) {
      this.user = session.user;
      this.instanceOwner = session.instanceOwner;
    }
  }

  initialise(
    session: Session | null = null,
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
    initialSession: Session | null,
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
    const { library, player } = this;
    library.status = "loading";
    this.online = navigator.onLine;
    await player.start();
    window.addEventListener("online", () => {
      this.online = true;
      if (this.user) {
        void this.#trySync();
        void this.refreshMediaReadiness();
      }
    });
    window.addEventListener("offline", () => {
      this.online = false;
    });
    try {
      if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
        const { fixtureStorageKey, fixtureImageEntities, fixtureLibraryFor, isFixtureProfileId } =
          await import("#fixtures");
        const storedProfile = localStorage.getItem(fixtureStorageKey);
        this.fixtureProfile =
          initialFixtureProfile ?? (isFixtureProfileId(storedProfile) ? storedProfile : "standard");
        localStorage.setItem(fixtureStorageKey, this.fixtureProfile);
        const snapshot = fixtureLibraryFor(this.fixtureProfile);
        library.loadFixture(snapshot, fixtureImageEntities(snapshot));
        player.restoreStatus = "ready";
        await player.connect();
        return;
      }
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
      const profileData = await getProfiles(this.client);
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
      if (!this.#readinessTimer) {
        this.#readinessTimer = setInterval(() => void this.refreshMediaReadiness(), 15_000);
      }
      if (
        initialLibrary &&
        (!initialLibrary.profileId || initialLibrary.profileId === this.activeProfileId)
      ) {
        library.load(initialLibrary.entities, "network");
        await player.restore();
        void player.connect();
        void cacheLibrarySnapshot(this.client, session.user.id, initialLibrary)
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
      const result = await loadSnapshot(this.client, session.user.id);
      library.load(result.entities, result.source);
      await player.restore();
      void player.connect();
      void this.#trySync();
    } catch (error) {
      library.fail();
      if (player.restoreStatus !== "ready") {
        player.restoreStatus = "error";
      }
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

  publishLibrary(library: { entities: PublicLibraryEntity[]; revision: number }): void {
    const query = getAppData();
    const data = query.current;
    if (data) {
      query.set({
        ...data,
        librarySnapshot: {
          ...library,
          profileId: this.activeProfileId,
        },
      });
    }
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
    if (!this.user || fixturesEnabled) {
      return this.mediaTransformAvailable;
    }
    try {
      const readiness = await getSystemReadiness(this.client);
      this.mediaTransformAvailable = readiness.capabilities.mediaTransform.available;
      void this.uploads.commitUploaded();
      if (!this.online && navigator.onLine) {
        // The server answers again, which the browser's own event does not tell.
        await this.#trySync();
      }
    } catch {
      this.mediaTransformAvailable = false;
    }
    return this.mediaTransformAvailable;
  }

  clearSession() {
    this.player.clear();
    this.offline.stop();
    this.user = null;
    this.instanceOwner = false;
  }

  async switchFixtureProfile(profile: FixtureProfileId) {
    if (!dev || import.meta.env.VITE_USE_FIXTURES !== "true" || profile === this.fixtureProfile) {
      return;
    }
    const { fixtureStorageKey, fixtureImageEntities, fixtureLibraryFor } =
      await import("#fixtures");
    this.player.reset();
    this.fixtureProfile = profile;
    const snapshot = fixtureLibraryFor(profile);
    this.library.loadFixture(snapshot, fixtureImageEntities(snapshot));
    this.player.restoreStatus = "ready";
    localStorage.setItem(fixtureStorageKey, profile);
    await this.player.connect();
  }

  dismissError() {
    this.error = null;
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

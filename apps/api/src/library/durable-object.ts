import { EntityRedirectTypeSchema, type EntityRedirectType } from "@streamist/core/api";
import type { RetryJobRequest } from "@streamist/core/ingest";
import type { ContextTrack } from "@streamist/core/library";
import {
  contextTracksOf,
  libraryIndexOf,
  type LibraryView,
  type LibraryViewOptions,
} from "@streamist/core/library-part";
import {
  LibraryCommandPlanError,
  previewArtistMerge,
  type LibraryCommand,
} from "@streamist/core/management";
import { playbackSummary, type Play, type PlayPurgeRequest } from "@streamist/core/playback";
import { UserIdSchema } from "@streamist/core/primitives";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { playbackHubName } from "../playback/hub-name.ts";
import { readTrackAnalysis } from "./analysis.ts";
import { attachmentRoom } from "./attachments.ts";
import { previewAlbumMergeChange, previewTrackBatchChange } from "./change-previews.ts";
import { dispatchCloud, checkCloud, takeSlot, releaseSlot } from "./cloud-jobs.ts";
import { entitiesForCommand, executeLibraryCommand } from "./commands.ts";
import {
  processDeletionOutbox,
  reconcileObjectDeletions,
  scheduleDeletionAlarm,
} from "./deletion.ts";
import { handleEmbeddedCue, type EmbeddedCueReport } from "./embedded-cue.ts";
import { importLibraryBatch } from "./import.ts";
import {
  claimJobItem,
  completeJobItem,
  createJob,
  failJobItem,
  getJob,
  jobItems,
  listJobs,
  moveJobToCloud,
  removeJob,
  retryJob,
  type JobItemClaim,
  type JobItemCompletion,
  type JobItemFailure,
  type JobPageRequest,
} from "./jobs.ts";
import { backup, repair, usage } from "./maintenance.ts";
import { resolveMediaArchive, resolveMediaLinks } from "./media.ts";
import { migrate } from "./migrate.ts";
import {
  listPlays,
  playsAfter,
  purgePlays,
  recordPlays,
  type HistoryCursor,
  type PlayPosition,
} from "./plays.ts";
import {
  changeProfile,
  createProfile,
  listProfiles,
  ownerProfiles,
  projectedLibrary,
  requestedProfile,
  type ProfileOperation,
} from "./profiles.ts";
import {
  libraryIndex,
  readTrackDetails,
  readTrackTexts,
  servePublicMedia,
} from "./public-library.ts";
import countOwnerImages from "./queries/images/count-owner-images.sql";
import releaseFinishedDispatch from "./queries/jobs/release-finished-dispatch.sql";
import { pruneEntityRedirects, resolveEntityRedirect } from "./redirects.ts";
import {
  emptyLibrary,
  holdLibrary,
  isHeld,
  loadLibraryBackup,
  raiseRevision,
  releaseLibrary,
  restoreState,
} from "./restore.ts";
import { fail, ok } from "./result.ts";
import type { BootstrapMetadata, BootstrapSession } from "./routes.ts";
import { entityExists, serveSnapshot } from "./snapshot.ts";
import { discardUncommittedSource } from "./source-cleanup.ts";
import { commitSource, type SourceCommit } from "./source-commit.ts";
import { currentRevision } from "./store.ts";
import { pruneSyncHistory, pullChanges, pushMutations, type SyncRequest } from "./sync.ts";
import { listTrash, purgeTrash, restoreTrash, trashOriginals } from "./trash.ts";
import type {
  DeliveredSnapshotCache,
  LibraryCaller,
  PublicSnapshotCache,
  SnapshotLoadResult,
} from "./types.ts";
import { storeUploadedFile, type UploadedFile } from "./uploads.ts";

/** How long changes gather before the open pages hear of them. */
const ANNOUNCE_DELAY_MILLIS = 200;

/**
 * How long changes of the imports gather before the open pages hear of them: an import changes
 * them many times a second, and each notice has every page read its imports again.
 */
const ANNOUNCE_JOBS_DELAY_MILLIS = 5_000;

export class LibraryDurableObject extends DurableObject<Env> {
  // The domain modules receive this object; expose the storage and bindings to them.
  declare public readonly ctx: DurableObjectState<{}>;
  declare public readonly env: Env;

  readonly sql: SqlStorage;

  publicSnapshotCache: PublicSnapshotCache | null = null;
  deliveredSnapshotCache: DeliveredSnapshotCache | null = null;
  deliveredSnapshotInFlight: {
    key: string;
    value: Promise<SnapshotLoadResult>;
  } | null = null;

  #announcing = false;
  #announcingJobs = false;

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);

    this.sql = state.storage.sql;
    void state.blockConcurrencyWhile(async () => {
      migrate(this);
      pruneSyncHistory(this);
      pruneEntityRedirects(this);
      await scheduleDeletionAlarm(this);
    });
  }

  override async alarm(): Promise<void> {
    if (isHeld(this)) {
      return;
    }
    try {
      await checkCloud(this);
    } finally {
      await processDeletionOutbox(this);
    }
  }

  scheduleMaintenance() {
    return scheduleDeletionAlarm(this);
  }
  dispatchCloud() {
    return dispatchCloud(this);
  }
  takeSlot(itemId: string, owner: string, fence: number) {
    return this.ctx.storage.transactionSync(() => takeSlot(this, itemId, owner, fence));
  }
  releaseSlot(itemId: string, owner: string, fence: number) {
    releaseSlot(this, itemId, owner, fence);
  }

  private refill(itemId: string) {
    if (releaseFinishedDispatch.runSync(this.sql, { itemId })) {
      this.ctx.waitUntil(dispatchCloud(this));
    }
  }

  /**
   * The playback hubs of the library's profiles: the owner's and each managed profile's. Every
   * open page is connected to one of them.
   */
  #playbackHubs() {
    const name = this.ctx.id.name;
    if (!name) {
      return [];
    }
    return ownerProfiles(this).map((profile) =>
      this.env.PLAYBACK.getByName(
        playbackHubName(name, profile.kind === "owner" ? null : profile.id),
      ),
    );
  }

  /**
   * Tells the account's open pages, through its profiles' playback hubs, that the library
   * changed, so that they pull the change. One notice covers the changes of a moment.
   */
  announceChange(): void {
    const name = this.ctx.id.name;
    if (this.#announcing || !name) {
      return;
    }
    this.#announcing = true;
    setTimeout(() => {
      this.#announcing = false;
      const revision = currentRevision(this);
      for (const hub of this.#playbackHubs()) {
        hub.libraryChanged(revision).catch((error: unknown) => {
          console.warn(
            structuredLog("warn", "library.announce_change_failed", {
              libraryName: name,
              ...diagnosticError(error),
            }),
          );
        });
      }
    }, ANNOUNCE_DELAY_MILLIS);
  }

  /**
   * Tells the account's open pages, through its profiles' playback hubs, that its imports moved
   * on, so that they read them again instead of asking over and over.
   */
  announceJobs(): void {
    const name = this.ctx.id.name;
    if (this.#announcingJobs || !name) {
      return;
    }
    this.#announcingJobs = true;
    setTimeout(() => {
      this.#announcingJobs = false;
      for (const hub of this.#playbackHubs()) {
        hub.jobsChanged().catch((error: unknown) => {
          console.warn(
            structuredLog("warn", "library.announce_jobs_failed", {
              libraryName: name,
              ...diagnosticError(error),
            }),
          );
        });
      }
    }, ANNOUNCE_JOBS_DELAY_MILLIS);
  }

  // Library reads, as the caller's profile sees them. The snapshot and media stay Responses:
  // their headers and streamed bodies are the point.

  revision(): number {
    return currentRevision(this);
  }

  snapshot(
    caller: LibraryCaller,
    view?: LibraryView,
    options?: LibraryViewOptions,
    bootstrap?: BootstrapMetadata,
  ): Promise<Response> {
    return serveSnapshot(this, caller, view, options, bootstrap);
  }

  /**
   * The snapshot of a bootstrap, with the session and, when `playback` asks for it, what the
   * playback hub of the caller's profile plays and played last, whose tracks the part of a large
   * library then includes. Only the library knows which hub that is.
   */
  async bootstrap(
    caller: LibraryCaller,
    view: LibraryView | undefined,
    session: BootstrapSession,
    playback: boolean,
    query?: string,
  ): Promise<Response> {
    const name = this.ctx.id.name;
    const overview =
      playback && name
        ? await this.env.PLAYBACK.getByName(playbackHubName(name, this.playbackProfile(caller)))
            .overview()
            .catch(() => null)
        : null;
    return serveSnapshot(
      this,
      caller,
      view,
      {
        recent: overview ? playbackSummary(overview.session).trackIds : undefined,
        query,
      },
      {
        session,
        overview,
      },
    );
  }

  /**
   * The managed profile whose playback hub the caller plays in, or null for the owner's. A page
   * that names the owner's profile by its ID plays in the owner's hub, as one that names none.
   */
  playbackProfile(caller: LibraryCaller): string | null {
    const profile = requestedProfile(this, caller);
    return profile.kind === "owner" ? null : profile.id;
  }

  /** Whether `profileId` names a managed profile of the library, which has a playback hub. */
  hasManagedProfile(profileId: string): boolean {
    return ownerProfiles(this).some(({ id, kind }) => id === profileId && kind === "managed");
  }

  sync(caller: LibraryCaller, request: SyncRequest) {
    return pullChanges(this, caller, request);
  }

  /**
   * What decides the order of the caller's tracks in a playback context built from the library,
   * such as all tracks: the server builds the queue the CLI and agents read from it.
   */
  contextTracks(caller: LibraryCaller): ContextTrack[] {
    const profile = requestedProfile(this, caller);
    return contextTracksOf(
      profile.kind === "owner"
        ? libraryIndex(this)
        : libraryIndexOf(projectedLibrary(this, profile)),
    );
  }

  // What the caller's profile played.

  recordPlays(caller: LibraryCaller, plays: readonly Play[]) {
    return recordPlays(this, caller, plays);
  }

  plays(caller: LibraryCaller, after?: PlayPosition) {
    return listPlays(this, caller, after);
  }

  playsAfter(caller: LibraryCaller, from: HistoryCursor) {
    return playsAfter(this, caller, from);
  }

  /** Erases plays, also from what the profile's playback hub shows as played last. */
  async purgePlays(caller: LibraryCaller, request: PlayPurgeRequest) {
    const { purged, erased } = purgePlays(this, caller, request).data;
    const name = this.ctx.id.name;
    if (name) {
      await this.env.PLAYBACK.getByName(
        playbackHubName(name, this.playbackProfile(caller)),
      ).forgetHistory(erased);
    }
    return ok({ purged });
  }

  trackAnalysis(caller: LibraryCaller, trackId: string) {
    return this.#visibleTrack(caller, trackId)
      ? readTrackAnalysis(this, trackId)
      : fail(404, "Track analysis not found");
  }

  trackDetails(caller: LibraryCaller, trackId: string) {
    return this.#visibleTrack(caller, trackId)
      ? readTrackDetails(this, trackId)
      : fail(404, "Track not found");
  }

  /** For the query sandbox, about tracks that {@link sync} answered it. */
  trackTexts(trackIds: readonly string[]) {
    return readTrackTexts(this, trackIds);
  }

  entityRedirect(caller: LibraryCaller, entityType: EntityRedirectType, entityId: string) {
    const parsed = EntityRedirectTypeSchema.safeParse(entityType);
    if (!parsed.success) {
      return fail(400, "Invalid entity type");
    }
    return resolveEntityRedirect(this, caller, parsed.data, entityId);
  }

  media(caller: LibraryCaller, path: string, range: string | null): Promise<Response> {
    return servePublicMedia(this, caller, path, range);
  }

  mediaLinks(caller: LibraryCaller, request: unknown) {
    return resolveMediaLinks(this, caller, request);
  }

  mediaArchive(caller: LibraryCaller, request: unknown) {
    return resolveMediaArchive(this, caller, request);
  }

  jobs(page: JobPageRequest) {
    return listJobs(this, page);
  }

  job(caller: LibraryCaller, jobId: string) {
    return getJob(this, caller, jobId);
  }

  previewArtistMerge(
    caller: LibraryCaller,
    merge: Extract<LibraryCommand, { type: "artist.merge" }>,
  ) {
    try {
      const impact = previewArtistMerge(
        entitiesForCommand(this, merge),
        merge,
        UserIdSchema.parse(caller.userId),
        new Date().toISOString(),
      );
      return ok({
        revision: currentRevision(this),
        ...impact,
      });
    } catch (error) {
      if (error instanceof LibraryCommandPlanError) {
        return fail(422, error.code);
      }
      throw error;
    }
  }

  previewTrackBatch(
    caller: LibraryCaller,
    update: Extract<LibraryCommand, { type: "track.batchUpdate" }>,
  ) {
    return previewTrackBatchChange(this, caller, update);
  }

  previewAlbumMerge(
    caller: LibraryCaller,
    merge: Extract<LibraryCommand, { type: "album.merge" }>,
  ) {
    return previewAlbumMergeChange(this, caller, merge);
  }

  // Library changes.

  execute(caller: LibraryCaller, envelope: unknown) {
    return executeLibraryCommand(this, caller, envelope);
  }

  pushMutations(caller: LibraryCaller, request: unknown) {
    return pushMutations(this, caller, request);
  }

  // The trash. Only the owner's own view lists it: a managed profile must not see what is hidden
  // from it by way of what was deleted.

  trash(caller: LibraryCaller) {
    return this.#ownerView(caller) ? listTrash(this) : fail(403, "Trash is the owner's");
  }

  restoreTrash(caller: LibraryCaller, trashId: string) {
    return this.#ownerView(caller)
      ? restoreTrash(this, trashId)
      : fail(403, "Trash is the owner's");
  }

  /** The originals a deletion in the trash holds, as an archive to download. */
  trashOriginals(caller: LibraryCaller, trashId: string) {
    return this.#ownerView(caller)
      ? trashOriginals(this, trashId)
      : fail(403, "Trash is the owner's");
  }

  /** Purges one deletion, or every one with no id. Nothing brings it back after this. */
  async purgeTrash(caller: LibraryCaller, trashId: string | null) {
    if (!this.#ownerView(caller)) {
      return fail(403, "Trash is the owner's");
    }
    const purged = purgeTrash(this, trashId === null ? { all: true } : { ids: [trashId] });
    if (trashId !== null && purged === 0) {
      return fail(404, "Trash entry not found");
    }
    await scheduleDeletionAlarm(this);
    return ok({
      purged,
    });
  }

  // Profiles.

  profiles(caller: LibraryCaller) {
    return listProfiles(this, caller);
  }

  createProfile(caller: LibraryCaller, request: unknown) {
    return createProfile(this, caller, request);
  }

  changeProfile(profileId: string, operation: ProfileOperation) {
    return changeProfile(this, profileId, operation);
  }

  // Maintenance.

  /** Counts one request of the account on the UTC day, for the daily ceiling; returns the count. */
  countRequest(day: string): number {
    const key = `requests:${day}`;
    const kv = this.ctx.storage.kv;
    const count = (kv.get<number>(key) ?? 0) + 1;
    kv.put(key, count);
    if (count === 1) {
      for (const [previous] of kv.list({ prefix: "requests:" })) {
        if (previous !== key) {
          kv.delete(previous);
        }
      }
    }
    return count;
  }

  /** Images an owner has, for the ceiling an image upload checks. */
  imageCount(owner: { type: string; id: string }): number {
    const row = countOwnerImages.runSync(this.sql, { ownerType: owner.type, ownerId: owner.id });
    return row?.count ?? 0;
  }

  /** How many more attachments an album takes, or null when there is no such album. */
  attachmentRoom(albumId: string): number | null {
    return attachmentRoom(this, albumId);
  }

  /** Whether the library keeps a file as an attachment. */
  hasAttachment(attachmentId: string): boolean {
    return entityExists(this, "attachment", attachmentId);
  }

  usage() {
    return usage(this);
  }

  repair(
    apply: boolean,
    userId: string,
    executor: "cloud" | "local" = "cloud",
    trigger: "manual" | "scheduled" = "manual",
  ) {
    return repair(this, apply, userId, executor, trigger);
  }

  reconcileDeletions() {
    return reconcileObjectDeletions(this);
  }

  /** A Response, so a large library streams out instead of crossing RPC as one value. */
  backup(): Promise<Response> {
    return backup(this);
  }

  // Restoring a backup; see ops/restore.ts for the order of the steps.

  restoreState() {
    return {
      revision: currentRevision(this),
      state: restoreState(this),
    };
  }

  loadBackup(key: string) {
    return loadLibraryBackup(this, key);
  }

  hold(): number {
    return holdLibrary(this);
  }

  release(): Promise<void> {
    return releaseLibrary(this);
  }

  raiseRevision(seen: number): number {
    return raiseRevision(this, seen);
  }

  /** Has the open pages connect again, and so to the library the account uses now. */
  async disconnectPages(): Promise<void> {
    await Promise.all(this.#playbackHubs().map((hub) => hub.disconnect()));
  }

  /** Deletes the whole library. Its media stays in the bucket. */
  discard(): Promise<void> {
    return emptyLibrary(this);
  }

  // Transform jobs, for uploads, the Workflow and local transcoders.

  createJob(request: unknown) {
    return createJob(this, request);
  }

  jobItems(jobId: string) {
    return jobItems(this, jobId);
  }

  moveJobToCloud(jobId: string) {
    const result = moveJobToCloud(this, jobId);
    if (result.ok) {
      this.ctx.waitUntil(this.scheduleMaintenance());
    }
    return result;
  }

  retryJob(jobId: string, options?: RetryJobRequest) {
    const result = retryJob(this, jobId, options);
    if (result.ok) {
      this.ctx.waitUntil(this.scheduleMaintenance());
    }
    return result;
  }

  handleEmbeddedCue(jobId: string, report: EmbeddedCueReport) {
    const result = handleEmbeddedCue(this, jobId, report);
    if (result.ok) {
      this.refill(report.itemId);
    }
    return result;
  }

  removeJob(jobId: string) {
    return removeJob(this, jobId);
  }

  claimJobItem(jobId: string, claim: JobItemClaim) {
    return claimJobItem(this, jobId, claim);
  }

  completeJobItem(jobId: string, completion: JobItemCompletion) {
    const result = completeJobItem(this, jobId, completion);
    if (result.ok) {
      this.refill(completion.itemId);
    }
    return result;
  }

  failJobItem(jobId: string, failure: JobItemFailure) {
    const result = failJobItem(this, jobId, failure);
    if (result.ok) {
      this.refill(failure.itemId);
    }
    return result;
  }

  // Uploads.

  storeUploadedFile(caller: LibraryCaller, file: UploadedFile) {
    return storeUploadedFile(this, caller, file);
  }

  commitSource(caller: LibraryCaller, commit: SourceCommit) {
    const result = commitSource(this, caller, commit);
    if (result.ok && result.data.queue.length) {
      this.ctx.waitUntil(this.scheduleMaintenance());
    }
    return result;
  }

  /** Discards a source uploaded by `userId` that was never committed. */
  discardUncommittedSource(userId: string, sourceId: string) {
    return discardUncommittedSource(this, userId, sourceId);
  }

  /** Applies one batch of an import, at most once per `batchId`. */
  importLibraryBatch(request: { batchId: string; userId: string; batch: unknown }) {
    return importLibraryBatch(this, request);
  }

  /** Whether the caller views the library as its owner, not through a managed profile. */
  isOwnerView(caller: LibraryCaller): boolean {
    return this.#ownerView(caller);
  }

  #ownerView(caller: LibraryCaller): boolean {
    return requestedProfile(this, caller).kind === "owner";
  }

  #visibleTrack(caller: LibraryCaller, trackId: string): boolean {
    const profile = requestedProfile(this, caller);
    return (
      profile.kind === "owner" ||
      projectedLibrary(this, profile).some(
        (entity) => entity.entityType === "track" && entity.id === trackId,
      )
    );
  }
}

import {
  EntityRedirectTypeSchema,
  type ArtistsNamedRequest,
  type EntityRedirectType,
  type LibrarySearchRequest,
  type LibraryChangesRequest,
  type ReadEntitiesRequest,
  type SimilarCollectionsRequest,
} from "@streamist/core/api";
import type { LibraryPolicyUpdateRequest } from "@streamist/core/guidance";
import type { RetryJobRequest } from "@streamist/core/ingest";
import type { VisibilityPreviewRequest } from "@streamist/core/library";
import type {
  LibraryListRequest,
  LibraryPartRequest,
  LibraryView,
  LibraryViewOptions,
} from "@streamist/core/library-part";
import { LIMITS } from "@streamist/core/limits";
import {
  LibraryCommandPlanError,
  previewArtistMerge,
  type LibraryCommand,
} from "@streamist/core/management";
import {
  packIds,
  playbackSummary,
  type Play,
  type PlaybackContext,
  type PlayPurgeRequest,
  type TrackIdsRequest,
} from "@streamist/core/playback";
import { UserIdSchema, type TrackId } from "@streamist/core/primitives";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { playbackHubName } from "../playback/hub-name.ts";
import { readTrackAnalysis } from "./analysis.ts";
import { attachmentRoom } from "./attachments.ts";
import { backup, type LibraryBackup } from "./backup.ts";
import {
  previewAlbumMergeChange,
  previewArtistSplitChange,
  previewTrackBatchChange,
} from "./change-previews.ts";
import { copyEntities, copyStep, deviceStep, type CopyPosition, type CopyStep } from "./changes.ts";
import { dispatchCloud, checkCloud, takeSlot, releaseSlot } from "./cloud-jobs.ts";
import { entitiesForCommand, executeLibraryCommand } from "./commands.ts";
import { entitiesWithContents, listEntities, scopedEntities } from "./contents.ts";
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
import { repair, usage } from "./maintenance.ts";
import { nativeMediaEntities, resolveMediaArchive, resolveMediaLinks } from "./media.ts";
import { migrate } from "./migrate.ts";
import {
  artistsNamed,
  contextTrackIds,
  entitiesAround,
  entitiesWithNames,
  libraryPart,
  libraryStretch,
  similarCollections,
  tagsWithUsage,
  trackIds,
} from "./parts.ts";
import {
  listPlays,
  playsAfter,
  purgePlays,
  recordPlays,
  type HistoryCursor,
  type PlayPosition,
} from "./plays.ts";
import { readPolicy, writePolicy } from "./policy.ts";
import {
  changeProfile,
  createProfile,
  listProfiles,
  ownerProfiles,
  requestedProfile,
  type ProfileOperation,
} from "./profiles.ts";
import { readTrackDetails, readTrackFileTags, servePublicMedia } from "./public-library.ts";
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
import { LibraryScope } from "./scope.ts";
import { searchResults, tracksMatching } from "./search.ts";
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
import { visibilityPreview } from "./visibility-preview.ts";

/** Debounce window (ms) before broadcasting library revision updates to connected clients. */
const ANNOUNCE_DELAY_MILLIS = 200;

/**
 * Debounce window (ms) before broadcasting import job updates to connected clients.
 * Longer than `ANNOUNCE_DELAY_MILLIS` because active imports update job state many times per second.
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

  /** Returns playback hub stubs for the owner and all managed profiles. */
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
   * Schedules a debounced library-revision notification to all profile playback hubs so connected
   * clients pull incremental changes.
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
   * Schedules a debounced import-job notification to all profile playback hubs so connected
   * clients refresh job status without polling.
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
   * Builds a bootstrap response combining the library snapshot, session metadata, and (when
   * `playback` is true) playback hub state for the caller's profile so partial snapshots include
   * currently/recently played tracks.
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
   * Returns the managed profile ID for the caller's playback hub, or null for the owner's hub
   * (including when the caller explicitly passes the owner profile ID).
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

  /** Resolves a playback context that queues refer to, such as the whole library, into its tracks. */
  contextTrackIds(caller: LibraryCaller, context: PlaybackContext, startedAt: string): TrackId[] {
    return contextTrackIds(new LibraryScope(this, caller), context, startedAt);
  }

  /** Reads entities by ID, with what they contain if `contents` is set, or the next of a type. */
  entities(caller: LibraryCaller, request: ReadEntitiesRequest): Response {
    const scope = new LibraryScope(this, caller);
    const { entities, next } =
      "type" in request
        ? listEntities(scope, request.type, request.after)
        : {
            entities: request.contents
              ? entitiesWithContents(scope, request.ids)
              : request.names
                ? entitiesWithNames(scope, request.ids)
                : request.around
                  ? entitiesAround(scope, request.ids)
                  : scopedEntities(scope, request.ids),
            next: null,
          };
    // A stream, as RPC limits the size of values.
    return Response.json({
      ok: true,
      data: {
        revision: currentRevision(this),
        entities: nativeMediaEntities(entities, caller),
        next,
      },
    });
  }

  /** Tells a device what to do so that its copy of the library is up to date. */
  async changes(
    caller: LibraryCaller,
    library: string,
    request: LibraryChangesRequest,
  ): Promise<Response> {
    const step = await deviceStep(this, caller, library, request);
    return Response.json({
      ok: true,
      data: {
        ...step,
        entities: nativeMediaEntities(step.entities, caller),
      },
    });
  }

  /** Reads what the page of a view shows. */
  part(caller: LibraryCaller, { view, q }: LibraryPartRequest): Response {
    const { entities, part } = libraryPart(new LibraryScope(this, caller), view, {
      query: q,
    });
    return Response.json({
      ok: true,
      data: {
        revision: currentRevision(this),
        part,
        entities: nativeMediaEntities(entities, caller),
      },
    });
  }

  /** Tells what a profile would show with rules that are not saved yet. */
  visibilityPreview(caller: LibraryCaller, request: VisibilityPreviewRequest): Response {
    const { entities, ...preview } = visibilityPreview(new LibraryScope(this, caller), request);
    return Response.json({
      ok: true,
      data: {
        revision: currentRevision(this),
        ...preview,
        entities: nativeMediaEntities(entities, caller),
      },
    });
  }

  /** Lists the tracks that playing something plays. */
  trackIds(caller: LibraryCaller, request: TrackIdsRequest): Response {
    const { startedAt, ids } = trackIds(new LibraryScope(this, caller), request);
    return Response.json({
      ok: true,
      data: {
        revision: currentRevision(this),
        startedAt,
        ids: packIds(ids),
      },
    });
  }

  artistsNamed(caller: LibraryCaller, { names }: ArtistsNamedRequest) {
    return ok({ artists: artistsNamed(new LibraryScope(this, caller), names) });
  }

  similarCollections(caller: LibraryCaller, request: SimilarCollectionsRequest) {
    return ok(similarCollections(new LibraryScope(this, caller), request));
  }

  /** Reads a stretch of a list or of search results for a page. */
  list(caller: LibraryCaller, request: LibraryListRequest): Response {
    const { entities, stretch } = libraryStretch(new LibraryScope(this, caller), request);
    return Response.json({
      ok: true,
      data: {
        revision: currentRevision(this),
        ...stretch,
        entities: nativeMediaEntities(entities, caller),
      },
    });
  }

  search(caller: LibraryCaller, { query, kind, offset, limit }: LibrarySearchRequest) {
    const scope = new LibraryScope(this, caller);
    return ok({
      revision: currentRevision(this),
      ...searchResults(scope, query, {
        kind,
        offset,
        limit,
      }),
    });
  }

  /** Finds the tracks that a batch edit by query changes. */
  tracksMatching(caller: LibraryCaller, query: string) {
    const scope = new LibraryScope(this, caller);
    return ok({
      revision: currentRevision(this),
      ...tracksMatching(scope, query, LIMITS.playlistTracks),
    });
  }

  tags(caller: LibraryCaller) {
    return ok({
      revision: currentRevision(this),
      tags: tagsWithUsage(new LibraryScope(this, caller)),
    });
  }

  // Play history for the caller's profile.

  recordPlays(caller: LibraryCaller, plays: readonly Play[]) {
    return recordPlays(this, caller, plays);
  }

  plays(caller: LibraryCaller, after?: PlayPosition) {
    return listPlays(this, caller, after);
  }

  playsAfter(caller: LibraryCaller, from: HistoryCursor) {
    return playsAfter(this, caller, from);
  }

  /** Purges play history records and clears matching last-played state from the profile's playback hub. */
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

  trackFileTags(caller: LibraryCaller, trackId: string) {
    return this.#visibleTrack(caller, trackId)
      ? readTrackFileTags(this, trackId)
      : fail(404, "Track not found");
  }

  /** Tells the query sandbox at `position` what to copy next. */
  copyStep(caller: LibraryCaller, position: CopyPosition): CopyStep {
    return copyStep(this, caller, position);
  }

  /** Returns entities that `copyStep` listed for a managed profile. */
  copyEntities(caller: LibraryCaller, ids: readonly string[]) {
    return copyEntities(this, caller, ids);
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

  policy() {
    return readPolicy(this);
  }

  savePolicy(update: LibraryPolicyUpdateRequest) {
    return writePolicy(this, update);
  }

  previewArtistSplit(
    caller: LibraryCaller,
    split: Extract<LibraryCommand, { type: "artist.split" }>,
  ) {
    return previewArtistSplitChange(this, caller, split);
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

  // Trash operations. Restricted to the owner view so managed profiles cannot inspect hidden items.

  trash(caller: LibraryCaller) {
    return this.#ownerView(caller) ? listTrash(this) : fail(403, "Trash is the owner's");
  }

  restoreTrash(caller: LibraryCaller, trashId: string) {
    return this.#ownerView(caller)
      ? restoreTrash(this, trashId)
      : fail(403, "Trash is the owner's");
  }

  /** Plans a downloadable ZIP archive of the original files retained by a trash entry. */
  trashOriginals(caller: LibraryCaller, trashId: string) {
    return this.#ownerView(caller)
      ? trashOriginals(this, trashId)
      : fail(403, "Trash is the owner's");
  }

  /** Permanently purges one trash entry (or all entries if `trashId` is null). Irreversible. */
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

  /** Increments and returns the account's request count for the given UTC date (`YYYY-MM-DD`). */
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

  /** Returns the current image count for an owner entity to enforce upload limits. */
  imageCount(owner: { type: string; id: string }): number {
    const row = countOwnerImages.runSync(this.sql, { ownerId: owner.id });
    return row?.count ?? 0;
  }

  /** Returns remaining attachment capacity for an album, or null if the album does not exist. */
  attachmentRoom(albumId: string): number | null {
    return attachmentRoom(this, albumId);
  }

  /** Returns whether an attachment entity exists in the library. */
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

  /** Returns a gzipped JSON backup as a stream, which RPC does not limit in size. */
  backup(): Promise<LibraryBackup> {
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

  /** Disconnects all WebSocket clients so they reconnect to the account's newly active library. */
  async disconnectPages(): Promise<void> {
    await Promise.all(this.#playbackHubs().map((hub) => hub.disconnect()));
  }

  /** Deletes all Durable Object state for this library while preserving its R2 media objects. */
  discard(): Promise<void> {
    return emptyLibrary(this);
  }

  // Transform jobs, for uploads, the Workflow and local transcoders.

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
    return new LibraryScope(this, caller).has("track", trackId);
  }
}

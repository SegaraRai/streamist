import {
  ArtistMergeCommandSchema,
  LibraryCommandPlanError,
  UserIdSchema,
  previewArtistMerge,
} from "@streamist/core";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { jsonError } from "../utils.ts";
import { readTrackAnalysis } from "./analysis.ts";
import { entitiesForCommand, executeLibraryCommand } from "./commands.ts";
import {
  processDeletionOutbox,
  reconcileObjectDeletions,
  scheduleDeletionAlarm,
} from "./deletion.ts";
import {
  claimJobItem,
  completeJobItem,
  createJob,
  failJobItem,
  getJob,
  importMigrationBatch,
  jobItems,
  listJobs,
  retryJob,
  type JobItemClaim,
  type JobItemCompletion,
  type JobItemFailure,
} from "./jobs.ts";
import { backup, repair, usage } from "./maintenance.ts";
import { resolveMediaLinks } from "./media.ts";
import { upgradePlaybackSocket } from "./playback-socket.ts";
import {
  changeProfile,
  createProfile,
  listProfiles,
  projectedLibrary,
  requestedProfile,
  type ProfileOperation,
} from "./profiles.ts";
import { readTrackDetails, servePublicMedia } from "./public-library.ts";
import { fail, ok } from "./result.ts";
import { serveSnapshot } from "./snapshot.ts";
import { commitSource, type SourceCommit } from "./source-commit.ts";
import { currentRevision, migrate } from "./store.ts";
import { pullChanges, pushMutations } from "./sync.ts";
import type {
  DeliveredSnapshotCache,
  LibraryCaller,
  PublicSnapshotCache,
  SnapshotLoadResult,
} from "./types.ts";
import { storeUploadedFile, type UploadedFile } from "./uploads.ts";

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

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);

    this.sql = state.storage.sql;
    void state.blockConcurrencyWhile(async () => {
      migrate(this);
      await scheduleDeletionAlarm(this);
    });
  }

  override async alarm(): Promise<void> {
    await processDeletionOutbox(this);
  }

  /** Only the playback socket arrives over HTTP: a WebSocket upgrade cannot use RPC. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return upgradePlaybackSocket(this, new URL(request.url));
    }
    return jsonError("Not found", 404);
  }

  // Library reads, as the caller's profile sees them. The snapshot and media stay Responses:
  // their headers and streamed bodies are the point.

  revision(): number {
    return currentRevision(this);
  }

  snapshot(caller: LibraryCaller): Promise<Response> {
    return serveSnapshot(this, caller);
  }

  sync(caller: LibraryCaller, cursor: { after?: string | undefined; limit?: string | undefined }) {
    return pullChanges(this, caller, cursor);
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

  media(caller: LibraryCaller, path: string, range: string | null): Promise<Response> {
    return servePublicMedia(this, caller, path, range);
  }

  mediaLinks(caller: LibraryCaller, request: unknown) {
    return resolveMediaLinks(this, caller, request);
  }

  jobs(page: { limit?: string | undefined; cursor?: string | undefined }) {
    return listJobs(this, page);
  }

  job(caller: LibraryCaller, jobId: string) {
    return getJob(this, caller, jobId);
  }

  previewArtistMerge(
    caller: LibraryCaller,
    sourceArtistId: string | null,
    targetArtistId: string | null,
  ) {
    const parsed = ArtistMergeCommandSchema.safeParse({
      type: "artist.merge",
      sourceArtistId,
      targetArtistId,
    });
    if (!parsed.success) {
      return fail(400, "Invalid merge");
    }
    try {
      const impact = previewArtistMerge(
        entitiesForCommand(this, parsed.data),
        parsed.data,
        UserIdSchema.parse(caller.userId),
        new Date().toISOString(),
      );
      return ok({ revision: currentRevision(this), ...impact });
    } catch (error) {
      if (error instanceof LibraryCommandPlanError) {
        return fail(422, error.code);
      }
      throw error;
    }
  }

  // Library changes.

  execute(caller: LibraryCaller, envelope: unknown) {
    return executeLibraryCommand(this, caller, envelope);
  }

  pushMutations(caller: LibraryCaller, request: unknown) {
    return pushMutations(this, caller, request);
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

  usage() {
    return usage(this);
  }

  repair(apply: boolean) {
    return repair(this, apply);
  }

  reconcileDeletions() {
    return reconcileObjectDeletions(this);
  }

  /** A Response, so a large library streams out instead of crossing RPC as one value. */
  backup(): Promise<Response> {
    return backup(this);
  }

  // Transform jobs, for uploads, the Workflow and local transcoders.

  createJob(request: unknown) {
    return createJob(this, request);
  }

  jobItems(jobId: string) {
    return jobItems(this, jobId);
  }

  retryJob(jobId: string) {
    return retryJob(this, jobId);
  }

  claimJobItem(jobId: string, claim: JobItemClaim) {
    return claimJobItem(this, jobId, claim);
  }

  completeJobItem(jobId: string, completion: JobItemCompletion) {
    return completeJobItem(this, jobId, completion);
  }

  failJobItem(jobId: string, failure: JobItemFailure) {
    return failJobItem(this, jobId, failure);
  }

  // Uploads.

  storeUploadedFile(caller: LibraryCaller, file: UploadedFile) {
    return storeUploadedFile(this, caller, file);
  }

  commitSource(caller: LibraryCaller, commit: SourceCommit) {
    return commitSource(this, caller, commit);
  }

  importMigrationBatch(batch: unknown) {
    return importMigrationBatch(this, batch);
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

  override async webSocketMessage(socket: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (typeof message !== "string" || message.length > 64_000) {
      socket.close(1009, "Message too large");
      return;
    }
    const attachment = socket.deserializeAttachment() as { sessionId?: string } | null;
    const sessionId = attachment?.sessionId;
    if (!sessionId) {
      return;
    }
    this.sql.exec(
      `INSERT INTO playback_state(session_id, payload, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET payload = excluded.payload,
       updated_at = excluded.updated_at`,
      sessionId,
      message,
      Date.now(),
    );
    for (const peer of this.ctx.getWebSockets(sessionId)) {
      if (peer !== socket) {
        peer.send(message);
      }
    }
  }
}

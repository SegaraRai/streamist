import {
  ArtistMergeCommandSchema,
  LibraryCommandPlanError,
  UserIdSchema,
  previewArtistMerge,
} from "@streamist/core";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { jsonError } from "../utils.ts";
import { serveTrackAnalysis } from "./analysis.ts";
import { entitiesForCommand, executeLibraryCommand } from "./commands.ts";
import {
  processDeletionOutbox,
  reconcileObjectDeletions,
  scheduleDeletionAlarm,
} from "./deletion.ts";
import {
  createJob,
  getJob,
  handleJobCommand,
  importMigrationBatch,
  jobDiagnostics,
  listJobs,
  type JobAction,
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
import { servePublicMedia, serveTrackDetails } from "./public-library.ts";
import { serveSnapshot } from "./snapshot.ts";
import { currentRevision, migrate } from "./store.ts";
import { pullChanges, pushMutations } from "./sync.ts";
import type {
  DeliveredSnapshotCache,
  LibraryCaller,
  PublicSnapshotCache,
  SnapshotLoadResult,
} from "./types.ts";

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

  // Library reads, as the caller's profile sees them.

  revision(): number {
    return currentRevision(this);
  }

  snapshot(caller: LibraryCaller): Promise<Response> {
    return serveSnapshot(this, caller);
  }

  sync(
    caller: LibraryCaller,
    cursor: { after?: string | undefined; limit?: string | undefined },
  ): Response {
    return pullChanges(this, caller, cursor);
  }

  trackAnalysis(caller: LibraryCaller, trackId: string): Response {
    return this.#visibleTrack(caller, trackId)
      ? serveTrackAnalysis(this, trackId)
      : jsonError("Track analysis not found", 404);
  }

  trackDetails(caller: LibraryCaller, trackId: string): Response {
    return this.#visibleTrack(caller, trackId)
      ? serveTrackDetails(this, trackId)
      : jsonError("Track not found", 404);
  }

  media(caller: LibraryCaller, path: string, range: string | null): Promise<Response> {
    return servePublicMedia(this, caller, path, range);
  }

  mediaLinks(caller: LibraryCaller, request: unknown): Response {
    return resolveMediaLinks(this, caller, request);
  }

  jobs(page: { limit?: string | undefined; cursor?: string | undefined }): Response {
    return listJobs(this, page);
  }

  job(caller: LibraryCaller, jobId: string): Response {
    return getJob(this, caller, jobId);
  }

  previewArtistMerge(
    caller: LibraryCaller,
    sourceArtistId: string | null,
    targetArtistId: string | null,
  ): Response {
    const parsed = ArtistMergeCommandSchema.safeParse({
      type: "artist.merge",
      sourceArtistId,
      targetArtistId,
    });
    if (!parsed.success) {
      return jsonError("Invalid merge", 400);
    }
    try {
      const impact = previewArtistMerge(
        entitiesForCommand(this, parsed.data),
        parsed.data,
        UserIdSchema.parse(caller.userId),
        new Date().toISOString(),
      );
      return Response.json({ revision: currentRevision(this), ...impact });
    } catch (error) {
      if (error instanceof LibraryCommandPlanError) {
        return jsonError(error.code, 422);
      }
      throw error;
    }
  }

  // Library changes.

  execute(caller: LibraryCaller, envelope: unknown): Response {
    return executeLibraryCommand(this, caller, envelope);
  }

  pushMutations(caller: LibraryCaller, request: unknown): Response {
    return pushMutations(this, caller, request);
  }

  // Profiles.

  profiles(caller: LibraryCaller): Response {
    return listProfiles(this, caller);
  }

  createProfile(caller: LibraryCaller, request: unknown): Response {
    return createProfile(this, caller, request);
  }

  changeProfile(profileId: string, operation: ProfileOperation): Response {
    return changeProfile(this, profileId, operation);
  }

  // Maintenance.

  usage(): Response {
    return usage(this);
  }

  repair(apply: boolean): Promise<Response> {
    return repair(this, apply);
  }

  reconcileDeletions(): Promise<Response> {
    return reconcileObjectDeletions(this);
  }

  backup(): Promise<Response> {
    return backup(this);
  }

  // Transform jobs, for uploads, the Workflow and local transcoders.

  createJob(request: unknown): Response {
    return createJob(this, request);
  }

  jobCommand(jobId: string, action: JobAction, input?: unknown): Response {
    return handleJobCommand(this, jobId, action, input);
  }

  jobDiagnostics(jobId: string): Response {
    return jobDiagnostics(this, jobId);
  }

  importMigrationBatch(batch: unknown): Response {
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

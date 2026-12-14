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
} from "./jobs.ts";
import { backup, repair, usage } from "./maintenance.ts";
import { resolveMediaLinks } from "./media.ts";
import { upgradePlaybackSocket } from "./playback-socket.ts";
import {
  createProfile,
  handleProfileRequest,
  listProfiles,
  projectedLibrary,
  requestedProfile,
} from "./profiles.ts";
import { servePublicMedia, serveTrackDetails } from "./public-library.ts";
import { serveSnapshot } from "./snapshot.ts";
import { currentRevision, migrate } from "./store.ts";
import { pullChanges, pushMutations } from "./sync.ts";
import type { DeliveredSnapshotCache, PublicSnapshotCache, SnapshotLoadResult } from "./types.ts";

export class LibraryDurableObject extends DurableObject<Env> {
  readonly sql: SqlStorage;

  publicSnapshotCache: PublicSnapshotCache | null = null;
  deliveredSnapshotCache: DeliveredSnapshotCache | null = null;
  deliveredSnapshotInFlight: {
    key: string;
    value: Promise<SnapshotLoadResult>;
  } | null = null;

  // The domain modules receive this object; expose the storage and bindings to them.
  declare public readonly ctx: DurableObjectState<{}>;
  declare public readonly env: Env;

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

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return upgradePlaybackSocket(this, url);
    }
    if (request.method === "GET" && url.pathname === "/snapshot") {
      return serveSnapshot(this, request);
    }
    if (request.method === "GET" && url.pathname === "/profiles") {
      return listProfiles(this, request, url);
    }
    if (request.method === "POST" && url.pathname === "/profiles") {
      return createProfile(this, request, url);
    }
    if (url.pathname.startsWith("/profiles/")) {
      return handleProfileRequest(this, request, url);
    }
    if (request.method === "GET" && url.pathname === "/internal/backup") {
      return backup(this);
    }
    if (request.method === "GET" && url.pathname === "/revision") {
      return Response.json({ ok: true, data: { revision: currentRevision(this) } });
    }
    if (request.method === "GET" && url.pathname === "/sync") {
      return pullChanges(this, request, url);
    }
    if (request.method === "POST" && url.pathname === "/mutations") {
      return pushMutations(this, request, url);
    }
    if (request.method === "GET" && url.pathname === "/artist-merge-preview") {
      const owner = UserIdSchema.safeParse(url.searchParams.get("userId"));
      const parsed = ArtistMergeCommandSchema.safeParse({
        type: "artist.merge",
        sourceArtistId: url.searchParams.get("sourceArtistId"),
        targetArtistId: url.searchParams.get("targetArtistId"),
      });
      if (!owner.success || !parsed.success) {
        return jsonError("Invalid merge", 400);
      }
      try {
        const impact = previewArtistMerge(
          entitiesForCommand(this, parsed.data),
          parsed.data,
          owner.data,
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
    if (request.method === "POST" && url.pathname === "/commands") {
      return executeLibraryCommand(this, request, url);
    }
    const trackPart = /^\/tracks\/([^/]+)\/(analysis|details)$/u.exec(url.pathname);
    if (request.method === "GET" && trackPart?.[1]) {
      const trackId = decodeURIComponent(trackPart[1]);
      const details = trackPart[2] === "details";
      const profile = requestedProfile(
        this,
        request,
        request.headers.get("x-streamist-owner-name") ?? undefined,
      );
      if (
        profile.kind === "managed" &&
        !projectedLibrary(this, profile).some(
          (entity) => entity.entityType === "track" && entity.id === trackId,
        )
      ) {
        return jsonError(details ? "Track not found" : "Track analysis not found", 404);
      }
      return details ? serveTrackDetails(this, trackId) : serveTrackAnalysis(this, trackId);
    }
    if (request.method === "GET" && url.pathname === "/usage") {
      return usage(this);
    }
    if (request.method === "GET" && url.pathname.startsWith("/media/")) {
      return servePublicMedia(this, request, url);
    }
    if (request.method === "POST" && url.pathname === "/media-links") {
      return resolveMediaLinks(this, request, url);
    }
    if (request.method === "POST" && url.pathname === "/repair") {
      return repair(this, url.searchParams.get("apply") === "true");
    }
    if (request.method === "POST" && url.pathname === "/reconcile/deletions") {
      return reconcileObjectDeletions(this);
    }
    if (request.method === "POST" && url.pathname === "/internal/jobs") {
      return createJob(this, request);
    }
    if (request.method === "POST" && url.pathname === "/internal/migrations/library") {
      return importMigrationBatch(this, request);
    }
    if (request.method === "POST" && url.pathname.startsWith("/internal/jobs/")) {
      return handleJobCommand(this, request, url);
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith("/internal/jobs/") &&
      url.pathname.endsWith("/diagnostics")
    ) {
      const jobId = url.pathname.slice("/internal/jobs/".length, -"/diagnostics".length);
      return jobDiagnostics(this, jobId);
    }
    if (request.method === "GET" && url.pathname === "/jobs") {
      return listJobs(this, url);
    }
    if (request.method === "GET" && url.pathname.startsWith("/jobs/")) {
      return getJob(this, url.pathname.slice("/jobs/".length), request);
    }
    return jsonError("Not found", 404);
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

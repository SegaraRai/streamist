import { randomUUIDv7 } from "node:crypto";

import {
  GrantRevokeResultSchema,
  GrantSummarySchema,
  InvitationCreatedSchema,
  InvitationSummarySchema,
  MemberSummarySchema,
  PasskeySummarySchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "@streamist/core/account";
import {
  CreateMediaLinksResponseSchema,
  GetJobResponseSchema,
  LibrarySearchResponseSchema,
  ListJobsResponseSchema,
  MatchTracksResponseSchema,
  MediaArchiveLinkSchema,
  ReadEntitiesResponseSchema,
  TagUsageResponseSchema,
  type MediaLink,
  type ReadEntitiesRequest,
} from "@streamist/core/api";
import { GuideListSchema, GuideSchema, LibraryPolicySchema } from "@streamist/core/guidance";
import {
  ProfileSchema,
  ProfileVisibilityRuleSchema,
  ProfilesResponseSchema,
  type ProfileVisibilityRule,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import { LibraryQueryResultSchema } from "@streamist/core/library-sql";
import {
  BackupStatusSchema,
  LibraryUsageSchema,
  ObjectReconciliationReportSchema,
  RepairReportSchema,
  TrashListSchema,
  TrashRestoreResultSchema,
} from "@streamist/core/maintenance";
import {
  AlbumMergePreviewSchema,
  ArtistMergePreviewSchema,
  ArtistSplitPreviewSchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  TrackBatchPreviewSchema,
  type AlbumMergeRequest,
  type ArtistSplitRequest,
  type LibraryCommand,
} from "@streamist/core/management";
import {
  PlaybackDeviceSchema,
  PlaybackQueuePageSchema,
  PlaybackSessionSchema,
  type PlaybackControlRequest,
  type PlaybackQueuePage,
} from "@streamist/core/playback";
import { RevisionSchema, UserIdSchema } from "@streamist/core/primitives";
import { z } from "zod";

import type { Api } from "../auth/session.ts";

/** Maximum number of entity IDs accepted by `ReadEntitiesRequestSchema`. */
const ENTITIES_PER_REQUEST = 1_000;

const UUIDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu;

function data<T>(result: { ok: true; data: T } | { ok: false; error: { message?: string } }): T {
  if (!result.ok) {
    throw new Error(result.error.message ?? "Streamist rejected the request");
  }
  return result.data;
}

const SessionSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    user: z.object({
      id: UserIdSchema,
    }),
    revision: RevisionSchema,
  }),
});

/** A successful answer with this data. */
const success = <T extends z.ZodType>(schema: T) =>
  z.object({
    ok: z.literal(true),
    data: schema,
  });

const PlaybackOverviewSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    serverTime: z.int(),
    devices: z.array(PlaybackDeviceSchema),
    session: PlaybackSessionSchema,
  }),
});

export type PlaybackOverview = z.infer<typeof PlaybackOverviewSchema>["data"];

/** Typed wrapper over the HTTP API, mirroring what the MCP tools can do. */
export class StreamistClient {
  readonly api: Api;

  constructor(api: Api) {
    this.api = api;
  }

  /** Fetches entities by ID; when `contents` is true, also includes collection contents and entities referenced by tracks. */
  async entities(ids: readonly string[], { contents = false } = {}) {
    // Non-UUID IDs cannot match any entity; the caller reports them as missing.
    const known = [...new Set(ids)].filter((id) => z.uuid().safeParse(id).success);
    const found = new Map<string, PublicLibraryEntity>();
    let revision = 0;
    for (let start = 0; start < known.length;) {
      const page = known.slice(start, start + ENTITIES_PER_REQUEST);
      const answer = await this.#readEntities({
        ids: page,
        contents,
      });
      revision = answer.revision;
      for (const entity of answer.entities) {
        found.set(entity.id, entity);
      }
      start = answer.next === null ? start + page.length : known.indexOf(answer.next);
    }
    return {
      entities: [...found.values()],
      revision,
    };
  }

  /** Lists all entities of a type, in the order in which they were created. */
  async list<K extends "album" | "artist" | "playlist" | "tag">(type: K) {
    const entities: Extract<PublicLibraryEntity, { entityType: K }>[] = [];
    let revision: number;
    let after: string | undefined;
    do {
      const page = await this.#readEntities({
        type,
        ...(after && { after }),
      });
      entities.push(...(page.entities as typeof entities));
      revision = page.revision;
      after = page.next ?? undefined;
    } while (after);
    return {
      entities,
      revision,
    };
  }

  /** Reads the artists and tags whose IDs occur anywhere in `value`, to show their names. */
  async named(value: unknown): Promise<PublicLibraryEntity[]> {
    const ids = JSON.stringify(value).match(UUIDS) ?? [];
    const { entities } = await this.entities(ids);
    return entities.filter(({ entityType }) => entityType === "artist" || entityType === "tag");
  }

  async #readEntities(request: ReadEntitiesRequest) {
    return data(
      ReadEntitiesResponseSchema.parse(
        await this.api.json("/api/library/entities", {
          body: request,
        }),
      ),
    );
  }

  async search(request: {
    query: string;
    kind?: string | undefined;
    offset: number;
    limit: number;
  }) {
    const params = new URLSearchParams({
      query: request.query,
      offset: String(request.offset),
      limit: String(request.limit),
      ...(request.kind && { kind: request.kind }),
    });
    return data(
      LibrarySearchResponseSchema.parse(
        await this.api.json(`/api/library/search?${String(params)}`),
      ),
    );
  }

  /** Finds the tracks that a batch edit by query changes. */
  async tracksMatching(query: string) {
    const params = new URLSearchParams({ query });
    return data(
      MatchTracksResponseSchema.parse(
        await this.api.json(`/api/library/tracks/matching?${String(params)}`),
      ),
    );
  }

  async tags() {
    return data(TagUsageResponseSchema.parse(await this.api.json("/api/library/tags")));
  }

  async entity<K extends PublicLibraryEntity["entityType"]>(kind: K, id: string) {
    const { entities } = await this.entities([id]);
    const found = entities.find((e) => e.entityType === kind && e.id === id);
    if (!found) {
      throw new Error(`No ${kind} ${id}`);
    }
    return found as Extract<PublicLibraryEntity, { entityType: K }>;
  }

  async jobs(params: { cursor?: string; limit?: number }) {
    const query = new URLSearchParams({ limit: String(params.limit ?? 30) });
    if (params.cursor) {
      query.set("cursor", params.cursor);
    }
    return data(ListJobsResponseSchema.parse(await this.api.json("/api/library/jobs?" + query)));
  }

  async job(jobId: string) {
    return data(GetJobResponseSchema.parse(await this.api.json("/api/library/jobs/" + jobId)));
  }

  async retryJob(
    jobId: string,
    options?: {
      itemId?: string;
      embeddedCue?:
        | {
            mode: "ignore";
          }
        | {
            mode: "encoding";
            encoding: string;
          };
    },
  ): Promise<void> {
    await this.api.json("/api/library/jobs/" + encodeURIComponent(jobId) + "/retry", {
      method: "POST",
      ...(options ? { body: options } : {}),
    });
  }

  async queryLibrary(sql: string) {
    return success(LibraryQueryResultSchema).parse(
      await this.api.json("/api/library/query", {
        method: "POST",
        body: {
          sql,
        },
      }),
    ).data;
  }

  async usage() {
    return success(LibraryUsageSchema).parse(await this.api.json("/api/manage/library/usage")).data;
  }

  async trash() {
    return success(TrashListSchema).parse(await this.api.json("/api/manage/library/trash")).data
      .entries;
  }

  async trashOriginals(trashId: string) {
    return success(MediaArchiveLinkSchema).parse(
      await this.api.json(
        "/api/manage/library/trash/" + encodeURIComponent(trashId) + "/originals",
        {
          method: "POST",
        },
      ),
    ).data;
  }

  async restoreTrash(trashId: string) {
    return success(TrashRestoreResultSchema).parse(
      await this.api.json("/api/manage/library/trash/" + encodeURIComponent(trashId) + "/restore", {
        method: "POST",
      }),
    ).data;
  }

  async checkLibrary() {
    return success(RepairReportSchema).parse(await this.api.json("/api/manage/library/repair"))
      .data;
  }

  async repairLibrary(options?: { transcode?: "cloud" | "local" }) {
    return success(RepairReportSchema).parse(
      await this.api.json("/api/manage/library/repair", {
        method: "POST",
        ...(options?.transcode
          ? {
              body: {
                transcode: options.transcode,
              },
            }
          : {}),
      }),
    ).data;
  }

  async reconcileDeletions() {
    return success(ObjectReconciliationReportSchema).parse(
      await this.api.json("/api/manage/library/reconcile/deletions", {
        method: "POST",
      }),
    ).data;
  }

  async profiles() {
    return success(ProfilesResponseSchema).parse(await this.api.json("/api/manage/profiles")).data
      .profiles;
  }

  async createProfile(body: { name: string; defaultVisibility: "visible" | "hidden" }) {
    return success(ProfileSchema).parse(
      await this.api.json("/api/manage/profiles", {
        body,
      }),
    ).data;
  }

  async updateProfile(
    profileId: string,
    body: { name?: string; defaultVisibility?: "visible" | "hidden" },
  ) {
    return success(ProfileSchema).parse(
      await this.api.json("/api/manage/profiles/" + encodeURIComponent(profileId), {
        method: "PATCH",
        body,
      }),
    ).data;
  }

  async deleteProfile(profileId: string): Promise<void> {
    await this.api.json("/api/manage/profiles/" + encodeURIComponent(profileId), {
      method: "DELETE",
    });
  }

  async profileRules(profileId: string): Promise<ProfileVisibilityRule[]> {
    return success(z.object({ rules: z.array(ProfileVisibilityRuleSchema) })).parse(
      await this.api.json("/api/manage/profiles/" + encodeURIComponent(profileId) + "/rules"),
    ).data.rules;
  }

  async setProfileRules(profileId: string, rules: unknown[]) {
    return success(z.object({ profile: ProfileSchema })).parse(
      await this.api.json("/api/manage/profiles/" + encodeURIComponent(profileId) + "/rules", {
        method: "PUT",
        body: {
          rules,
        },
      }),
    ).data.profile;
  }

  async updateUser(body: { displayName?: string; locale?: string }) {
    return success(
      z.object({
        displayName: z.string(),
        locale: z.string(),
        localeSetting: z.string(),
      }),
    ).parse(
      await this.api.json("/api/manage/account", {
        method: "PATCH",
        body,
      }),
    ).data;
  }

  async policy() {
    return success(LibraryPolicySchema).parse(await this.api.json("/api/manage/library/policy"))
      .data;
  }

  async guides() {
    return success(GuideListSchema).parse(await this.api.json("/api/manage/guides")).data.guides;
  }

  async guide(id: string) {
    return success(GuideSchema).parse(
      await this.api.json("/api/manage/guides/" + encodeURIComponent(id.toLowerCase())),
    ).data;
  }

  /** Moves remaining items of a local-transcoding job to server-side cloud transcoding. */
  async transcodeJobInCloud(jobId: string): Promise<void> {
    await this.api.json("/api/library/jobs/" + encodeURIComponent(jobId) + "/cloud", {
      method: "POST",
    });
  }

  /** Removes a completed or locally pending job and its unimported files from history. */
  async removeJob(jobId: string): Promise<void> {
    await this.api.json("/api/library/jobs/" + encodeURIComponent(jobId), {
      method: "DELETE",
    });
  }

  async mergePreview(sourceArtistId: string, targetArtistId: string, preserveCreditedAs = true) {
    return z
      .object({
        ok: z.literal(true),
        data: ArtistMergePreviewSchema,
      })
      .parse(
        await this.api.json("/api/manage/library/artist-merge-preview", {
          body: {
            sourceArtistId,
            targetArtistId,
            preserveCreditedAs,
          },
        }),
      ).data;
  }

  async artistSplitPreview(split: ArtistSplitRequest) {
    return z
      .object({
        ok: z.literal(true),
        data: ArtistSplitPreviewSchema,
      })
      .parse(
        await this.api.json("/api/manage/library/artist-split-preview", {
          body: split,
        }),
      ).data;
  }

  async albumMergePreview(merge: AlbumMergeRequest) {
    return z
      .object({
        ok: z.literal(true),
        data: AlbumMergePreviewSchema,
      })
      .parse(
        await this.api.json("/api/manage/library/album-merge-preview", {
          body: merge,
        }),
      ).data;
  }

  async trackBatchPreview(trackIds: readonly string[], patch: Record<string, unknown>) {
    return z
      .object({
        ok: z.literal(true),
        data: TrackBatchPreviewSchema,
      })
      .parse(
        await this.api.json("/api/manage/library/track-batch-preview", {
          body: {
            trackIds,
            patch,
          },
        }),
      ).data;
  }

  async mediaLinks(paths: readonly string[]): Promise<MediaLink[]> {
    const links: MediaLink[] = [];
    for (let start = 0; start < paths.length; start += 100) {
      const result = CreateMediaLinksResponseSchema.parse(
        await this.api.json("/api/media/links", {
          body: {
            paths: paths.slice(start, start + 100),
          },
        }),
      );
      links.push(...data(result).links);
    }
    return links;
  }

  /** Lists instance members; requires instance owner privileges. */
  async members() {
    return z
      .object({
        ok: z.literal(true),
        data: z.object({
          members: z.array(MemberSummarySchema),
        }),
      })
      .parse(await this.api.json("/api/manage/instance/members")).data.members;
  }

  /** Starts a backup in the background; requires instance owner privileges. */
  async startBackup() {
    return z
      .object({
        ok: z.literal(true),
        data: BackupStatusSchema,
      })
      .parse(
        await this.api.json("/api/manage/instance/backups", {
          method: "POST",
        }),
      ).data;
  }

  /** Returns backup status; requires instance owner privileges. */
  async backups() {
    return z
      .object({
        ok: z.literal(true),
        data: BackupStatusSchema,
      })
      .parse(await this.api.json("/api/manage/instance/backups")).data;
  }

  /** Lists pending invitation records (excluding their URLs); requires instance owner privileges. */
  async invitations() {
    return z
      .object({
        ok: z.literal(true),
        data: z.object({
          invitations: z.array(InvitationSummarySchema),
        }),
      })
      .parse(await this.api.json("/api/manage/instance/invitations")).data.invitations;
  }

  /** Creates a single-use member invitation link; if username is null, the invitee chooses one. */
  async invite(username: string | null) {
    return z
      .object({
        ok: z.literal(true),
        data: InvitationCreatedSchema,
      })
      .parse(
        await this.api.json("/api/manage/instance/invitations", {
          method: "POST",
          body: {
            username,
          },
        }),
      ).data;
  }

  async revokeInvitation(invitationId: string): Promise<void> {
    await this.api.json("/api/manage/instance/invitations/" + encodeURIComponent(invitationId), {
      method: "DELETE",
    });
  }

  /** Returns active browser sessions, connected OAuth apps, and registered passkeys. */
  async signins() {
    const [sessions, grants, passkeys] = await Promise.all([
      this.api.json("/api/manage/account/sessions"),
      this.api.json("/api/manage/account/grants"),
      this.api.json("/api/manage/account/passkeys"),
    ]);
    const ok = <T extends z.ZodRawShape>(shape: T) =>
      z.object({
        ok: z.literal(true),
        data: z.object(shape),
      });
    return {
      browsers: ok({
        sessions: z.array(SessionSummarySchema),
      }).parse(sessions).data.sessions,
      apps: ok({
        grants: z.array(GrantSummarySchema),
      }).parse(grants).data.grants,
      passkeys: ok({
        passkeys: z.array(PasskeySummarySchema),
      }).parse(passkeys).data.passkeys,
    };
  }

  async renameApp(appId: string, name: string | null): Promise<void> {
    await this.api.json("/api/manage/account/grants/" + encodeURIComponent(appId), {
      method: "PATCH",
      body: { name },
    });
  }

  /** Revokes an OAuth app grant; returns true if it revoked the current CLI session. */
  async disconnectApp(appId: string): Promise<boolean> {
    const value = await this.api.json("/api/manage/account/grants/" + encodeURIComponent(appId), {
      method: "DELETE",
    });
    return z
      .object({
        ok: z.literal(true),
        data: GrantRevokeResultSchema,
      })
      .parse(value).data.revokedCurrent;
  }

  async signOutBrowser(sessionId: string): Promise<void> {
    const value = await this.api.json(
      "/api/manage/account/sessions/" + encodeURIComponent(sessionId),
      {
        method: "DELETE",
      },
    );
    z.object({
      ok: z.literal(true),
      data: SessionRevokeResultSchema,
    }).parse(value);
  }

  /** Returns connected playback devices and the current playback session state. */
  async playback(): Promise<PlaybackOverview> {
    return data(PlaybackOverviewSchema.parse(await this.api.json("/api/playback")));
  }

  /** Returns a page of the playback queue in play order, starting from the current track if offset is omitted. */
  async playbackQueue(page: { offset?: number; limit?: number }): Promise<PlaybackQueuePage> {
    const query = new URLSearchParams();
    if (page.offset !== undefined) {
      query.set("offset", String(page.offset));
    }
    if (page.limit !== undefined) {
      query.set("limit", String(page.limit));
    }
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return data(
      z
        .object({
          ok: z.literal(true),
          data: PlaybackQueuePageSchema,
        })
        .parse(await this.api.json(`/api/playback/queue${suffix}`)),
    );
  }

  /** Sends a playback control or transfer request and returns the updated playback overview. */
  async controlPlayback(request: PlaybackControlRequest): Promise<PlaybackOverview> {
    return data(
      PlaybackOverviewSchema.parse(
        await this.api.json("/api/playback/control", {
          method: "POST",
          body: request,
        }),
      ),
    );
  }

  /**
   * Applies one library command. Without baseRevision the current revision is used, so the
   * command only fails on a conflict with edits made while it was in flight.
   */
  async apply(command: LibraryCommand, baseRevision?: number) {
    const session = SessionSchema.parse(await this.api.json("/api/session")).data;
    if (baseRevision !== undefined && session.revision !== baseRevision) {
      return {
        outcome: "conflict" as const,
        revision: session.revision,
      };
    }
    const envelope = LibraryCommandEnvelopeSchema.parse({
      commandId: randomUUIDv7(),
      userId: session.user.id,
      baseRevision: baseRevision ?? session.revision,
      createdAt: new Date().toISOString(),
      command,
    });
    return z
      .object({
        ok: z.literal(true),
        data: LibraryCommandReceiptSchema,
      })
      .parse(
        await this.api.json("/api/manage/library/commands", {
          body: envelope,
        }),
      ).data;
  }
}

import { browser, version } from "$app/env";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import {
  ArtistsNamedResponseSchema,
  BootstrapResponseSchema,
  CreateMediaArchiveResponseSchema,
  CreateMediaLinksResponseSchema,
  EntityRedirectResponseSchema,
  GetJobResponseSchema,
  GetSessionResponseSchema,
  LibraryListResponseSchema,
  LibraryPartResponseSchema,
  LibraryRevisionResponseSchema,
  ListJobsResponseSchema,
  PullChangesResponseSchema,
  ReadEntitiesResponseSchema,
  SimilarCollectionsResponseSchema,
  SystemReadinessResponseSchema,
  TrackDetailsResponseSchema,
  TrackIdsResponseSchema,
  type CreateMediaArchiveRequest,
  type EntityRedirectType,
  type MediaArchiveLink,
  type MediaLink,
  type Session,
} from "@streamist/core/api";
import type { RetryJobRequest } from "@streamist/core/ingest";
import { entityKey, type PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryListRequest, LibraryView } from "@streamist/core/library-part";
import {
  ArtistMergePreviewSchema,
  ArtistSplitPreviewSchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  LibraryCommandSchema,
  type ArtistMergePreview,
  type ArtistSplitRequest,
  type LibraryCommand,
  type LibraryCommandEnvelope,
} from "@streamist/core/management";
import { unpackIds, type TrackIdsRequest } from "@streamist/core/playback";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, apiErrorMessage, errorCodeMessage } from "#lib/i18n.ts";
import { layoutRouteData, type LayoutRouteData } from "#lib/library/route-data.ts";
import { databaseFor, purgeUserDatabase } from "#lib/offline/db.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { platform } from "#platform/client";
import { purgeOfflineFiles } from "#platform/offline-store";

export class ApiRequestError extends LocalizedError {
  readonly status: number;

  constructor(status: number, message: MessageDescriptor) {
    super(message);

    this.status = status;
  }
}

export async function requestJson(
  client: ClientContext,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const headers = new Headers(init?.headers);
  if (init?.body) {
    headers.set("content-type", "application/json");
  }
  const response = await client.api.request(path, { ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = apiErrorMessage(
      typeof body === "object" && body && "error" in body ? body.error : body,
      response.status,
    );
    throw new ApiRequestError(response.status, message);
  }
  return response.status === 204 ? null : response.json();
}

function unwrap<T>(result: { ok: boolean; data?: T; error?: unknown }): T {
  if (!result.ok || result.data === undefined) {
    throw new LocalizedError(msg`The server returned an invalid response.`);
  }
  return result.data;
}

export async function getSession(client: ClientContext): Promise<Session | null> {
  try {
    const parsed = GetSessionResponseSchema.parse(await requestJson(client, "/session"));
    const session = unwrap(parsed);
    rememberSession(client, session);
    return session;
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 401) {
      localStorage.removeItem(client.key("streamist:last-session"));
      return null;
    }
    if (error instanceof TypeError) {
      const saved = savedSession(client);
      if (saved) {
        return saved;
      }
    }
    throw error;
  }
}

/** Persists the session in localStorage so the app can open offline. */
export function rememberSession(client: ClientContext, session: Session): void {
  localStorage.setItem(client.key("streamist:last-session"), JSON.stringify(session));
}

function savedSession(client: ClientContext): Session | null {
  const saved = localStorage.getItem(client.key("streamist:last-session"));
  return saved
    ? unwrap(GetSessionResponseSchema.parse({ ok: true, data: JSON.parse(saved) }))
    : null;
}

/** Builds initial layout route data from the last cached session and library snapshot. */
export async function cachedAppData(client: ClientContext): Promise<LayoutRouteData | null> {
  const session = savedSession(client);
  if (!session) {
    return null;
  }
  const db = databaseFor(client, session.user.id);
  const state = await db.state.get("sync");
  if (!state) {
    return null;
  }
  const entities = (await db.entities.toArray()).map(({ value }) => value);
  return layoutRouteData({
    session,
    librarySnapshot: {
      entities,
      revision: state.revision,
      profileId: client.profile,
    },
  });
}

export async function getSystemReadiness(client: ClientContext) {
  return unwrap(
    SystemReadinessResponseSchema.parse(await requestJson(client, "/system/readiness")),
  );
}

/**
 * Returns whether the locally cached library can be updated incrementally: it must have been
 * written by the current release and under the active profile's current policy revision.
 */
export async function savedLibraryIsCurrent(
  client: ClientContext,
  userId: string,
  policyRevision: number,
): Promise<boolean> {
  const state = await databaseFor(client, userId).state.get("sync");
  return state?.release === version && state.policyRevision === policyRevision;
}

async function fetchLibrary(client: ClientContext) {
  const body = await requestJson(client, "/bootstrap");
  return unwrap(BootstrapResponseSchema.parse(body)).library;
}

/** Reads a stretch of a list or of search results, with the entities it names. */
export async function readList(
  client: ClientContext,
  { kinds, q, in: collectionId, order, offset, limit }: LibraryListRequest,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    kinds: kinds.join(","),
    offset: String(offset),
    limit: String(limit),
    ...(q !== undefined && { q }),
    ...(collectionId && { in: collectionId }),
    ...(order && { order }),
  });
  return unwrap(
    LibraryListResponseSchema.parse(
      await requestJson(client, `/library/list?${String(params)}`, signal ? { signal } : {}),
    ),
  );
}

/** Reads what the page of a view shows. */
export async function readPart(client: ClientContext, view: LibraryView, signal?: AbortSignal) {
  const params = new URLSearchParams({ view });
  return unwrap(
    LibraryPartResponseSchema.parse(
      await requestJson(client, `/library/part?${String(params)}`, signal ? { signal } : {}),
    ),
  );
}

/** Reads entities by ID with what they name, or with all that they contain. */
export async function readEntities(
  client: ClientContext,
  ids: readonly string[],
  besides: "names" | "contents" | "around",
): Promise<PublicLibraryEntity[]> {
  return unwrap(
    ReadEntitiesResponseSchema.parse(
      await requestJson(client, "/library/entities", {
        method: "POST",
        body: JSON.stringify({
          ids,
          [besides]: true,
        }),
      }),
    ),
  ).entities;
}

/** Lists the tracks that playing something plays. */
export async function readTrackIds(client: ClientContext, request: TrackIdsRequest) {
  const params = Object.entries(request).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, value]],
  );
  const { startedAt, ids } = unwrap(
    TrackIdsResponseSchema.parse(
      await requestJson(client, `/library/track-ids?${String(new URLSearchParams(params))}`),
    ),
  );
  return {
    startedAt,
    ids: unpackIds(ids),
  };
}

/** Finds the albums or artists whose names are the likest to that of one. */
export async function readSimilar(client: ClientContext, kind: "album" | "artist", id: string) {
  const params = new URLSearchParams({
    kind,
    id,
  });
  return unwrap(
    SimilarCollectionsResponseSchema.parse(
      await requestJson(client, `/library/similar?${String(params)}`),
    ),
  );
}

/** Finds the artists that have one of these names, or an alias alike. */
export async function readArtistsNamed(client: ClientContext, names: readonly string[]) {
  return unwrap(
    ArtistsNamedResponseSchema.parse(
      await requestJson(client, "/library/artists/named", {
        method: "POST",
        body: JSON.stringify({
          names,
        }),
      }),
    ),
  ).artists;
}

/** Fetches the full library snapshot and caches it in IndexedDB, falling back to cache offline. */
export async function loadSnapshot(
  client: ClientContext,
  userId: string,
  policyRevision: number | null,
): Promise<{
  entities: PublicLibraryEntity[];
  revision: number;
  source: "network" | "cache";
}> {
  const db = databaseFor(client, userId);
  try {
    const snapshot = await fetchLibrary(client);
    await cacheLibrarySnapshot(client, userId, snapshot, policyRevision);
    return { ...snapshot, source: "network" };
  } catch (error) {
    // Only an actual connectivity failure may fall back to cached user data.
    // Authentication, server and schema failures must remain visible.
    if (!(error instanceof TypeError)) {
      throw error;
    }
    const state = await db.state.get("sync");
    const cached = await db.entities.toArray();
    if (state && cached.length) {
      return {
        entities: cached.map(({ value }) => value),
        revision: state.revision,
        source: "cache",
      };
    }
    throw error;
  }
}

/**
 * Fetches the full library snapshot from the server without falling back to the local cache,
 * replacing the cached copy only after the request succeeds.
 */
export async function refreshSnapshot(
  client: ClientContext,
  userId: string,
  policyRevision: number | null,
): Promise<{
  entities: PublicLibraryEntity[];
  revision: number;
  source: "network";
}> {
  const snapshot = await fetchLibrary(client);
  await cacheLibrarySnapshot(client, userId, snapshot, policyRevision);
  return {
    ...snapshot,
    source: "network",
  };
}

export async function cacheLibrarySnapshot(
  client: ClientContext,
  userId: string,
  snapshot: { entities: PublicLibraryEntity[]; revision: number },
  policyRevision: number | null,
): Promise<void> {
  const db = databaseFor(client, userId);
  await db.transaction("rw", db.entities, db.state, async () => {
    await db.entities.clear();
    await db.entities.bulkPut(
      snapshot.entities.map((entity) => ({
        key: entityKey(entity.entityType, entity.id),
        value: entity,
      })),
    );
    await db.state.put({
      key: "sync",
      userId,
      revision: snapshot.revision,
      updatedAt: new Date().toISOString(),
      release: version,
      policyRevision,
    });
  });
}

/** Syncs the locally cached library with the server. Returns whether any data changed. */
export async function pullChanges(client: ClientContext, userId: string): Promise<boolean> {
  // Another tab or initial page load may update the local library while a sync request is in flight.
  let outrun = false;
  for (;;) {
    const pulled = await pullOnce(client, userId);
    if (pulled !== "outrun") {
      return pulled === "changed" || outrun;
    }
    outrun = true;
  }
}

/** Performs one sync pull; returns `"outrun"` if the local revision changed while in flight. */
async function pullOnce(
  client: ClientContext,
  userId: string,
): Promise<"changed" | "unchanged" | "outrun"> {
  const db = databaseFor(client, userId);
  const revision = (await db.state.get("sync"))?.revision ?? 0;
  const data = unwrap(
    PullChangesResponseSchema.parse(await requestJson(client, `/library/sync?after=${revision}`)),
  );
  if (!data.changed) {
    return "unchanged";
  }
  return db.transaction("rw", db.entities, db.state, async () => {
    const saved = await db.state.get("sync");
    if (data.mode === "delta" && (saved?.revision ?? 0) !== revision) {
      return "outrun";
    }
    if (data.mode === "snapshot") {
      await db.entities.clear();
    } else {
      await db.entities.bulkDelete(
        data.deleted.map(({ entityType, id }) => entityKey(entityType, id)),
      );
    }
    await db.entities.bulkPut(
      data.entities.map((entity) => ({
        key: entityKey(entity.entityType, entity.id),
        value: entity,
      })),
    );
    await db.state.put({
      ...saved,
      key: "sync",
      userId,
      revision: data.revision,
      updatedAt: new Date().toISOString(),
    });
    return "changed";
  });
}

/**
 * Follows the library on the server: a native app copies what changed, and a browser, which asks the
 * server for what it shows, only notes the revision. Returns whether the library changed.
 */
export async function followLibrary(client: ClientContext, userId: string): Promise<boolean> {
  if (platform !== "web") {
    return pullChanges(client, userId);
  }
  const { revision } = unwrap(
    LibraryRevisionResponseSchema.parse(await requestJson(client, "/library/revision")),
  );
  return noteRevision(client, userId, revision);
}

/** Notes the revision that a browser shows; returns whether it is another than before. */
export async function noteRevision(
  client: ClientContext,
  userId: string,
  revision: number,
): Promise<boolean> {
  const db = databaseFor(client, userId);
  return db.transaction("rw", db.state, async () => {
    const saved = await db.state.get("sync");
    if (saved?.revision === revision) {
      return false;
    }
    await db.state.put({
      ...saved,
      key: "sync",
      userId,
      revision,
      updatedAt: new Date().toISOString(),
    });
    return true;
  });
}

/** Returns the library revision currently cached on this device. */
export async function savedLibraryRevision(client: ClientContext, userId: string): Promise<number> {
  return (await databaseFor(client, userId).state.get("sync"))?.revision ?? 0;
}

export function uuidV7(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const timestamp = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[5 - index] = Math.floor(timestamp / 2 ** (index * 8)) & 0xff;
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function deviceId(client: ClientContext, userId: string): string {
  const key = `streamist-device:${client.key(userId)}`;
  let value = localStorage.getItem(key);
  if (!value) {
    value = uuidV7();
    localStorage.setItem(key, value);
  }
  return value;
}

export async function logout(client: ClientContext, userId: string): Promise<void> {
  const scoped = client.key(userId);
  await requestJson(client, "/auth/logout", { method: "POST" });
  await purgeOfflineFiles(client, userId);
  await purgeUserDatabase(client, userId);
  localStorage.removeItem(`streamist-device:${scoped}`);
  writePageCookie(pageCookies.device, "", client.href("/"), 0);
  for (let index = localStorage.length - 1; index >= 0; index--) {
    const key = localStorage.key(index);
    if (key?.startsWith(`streamist:search-history:${scoped}:`)) {
      localStorage.removeItem(key);
    }
  }
  localStorage.removeItem(client.key("streamist:profiles"));
  localStorage.removeItem(client.key("streamist:active-profile"));
  localStorage.removeItem(client.key("streamist:last-session"));
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.controller?.postMessage({ type: "PURGE_USER", userId });
  }
}

export async function getJobs(
  client: ClientContext,
  options: {
    cursor?: string;
    limit?: number;
  } = {},
) {
  const search = new URLSearchParams();
  if (options.cursor) {
    search.set("cursor", options.cursor);
  }
  if (options.limit) {
    search.set("limit", String(options.limit));
  }
  const query = search.size > 0 ? `?${search.toString()}` : "";
  return unwrap(ListJobsResponseSchema.parse(await requestJson(client, `/library/jobs${query}`)));
}

export async function retryJob(
  client: ClientContext,
  jobId: string,
  options?: RetryJobRequest,
): Promise<void> {
  await requestJson(client, `/library/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: "POST",
    ...(options ? { body: JSON.stringify(options) } : {}),
  });
}

/** Reassigns a locally-queued import job to be converted on the server instead. */
export async function convertJobInCloud(client: ClientContext, jobId: string): Promise<void> {
  await requestJson(client, `/library/jobs/${encodeURIComponent(jobId)}/cloud`, {
    method: "POST",
  });
}

/** Removes a job from import history and deletes any files it did not import. */
export async function removeJob(client: ClientContext, jobId: string): Promise<void> {
  await requestJson(client, `/library/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
  });
}

/** Track comment and lyrics omitted from the main library snapshot. */
export interface TrackText {
  comment: string | null;
  lyrics: string | null;
}

export async function getTrackText(client: ClientContext, trackId: string): Promise<TrackText> {
  const { comment, lyrics } = unwrap(
    TrackDetailsResponseSchema.parse(
      await requestJson(client, `/library/tracks/${encodeURIComponent(trackId)}/details`),
    ),
  );
  return { comment, lyrics };
}

export async function getJob(client: ClientContext, jobId: string) {
  return unwrap(
    GetJobResponseSchema.parse(
      await requestJson(client, `/library/jobs/${encodeURIComponent(jobId)}`),
    ),
  );
}

export async function getArtistMergePreview(
  client: ClientContext,
  sourceArtistId: string,
  targetArtistId: string,
  preserveCreditedAs = true,
) {
  const params = new URLSearchParams({ sourceArtistId, targetArtistId });
  if (!preserveCreditedAs) {
    params.set("preserveCreditedAs", "false");
  }
  const preview = ArtistMergePreviewSchema.parse(
    await requestJson(client, "/manage/library/artist-merge-preview?" + params, {
      cache: "no-store",
    }),
  );
  if (preview.removedArtist.id !== sourceArtistId || preview.retainedArtist.id !== targetArtistId) {
    throw new LocalizedError(msg`The server returned an invalid response.`);
  }
  return preview;
}

// A confirmed merge or split must never enter the offline queue, which rebases edits on conflict.
export async function applyArtistMerge(
  client: ClientContext,
  userId: string,
  preview: ArtistMergePreview,
  preserveCreditedAs = true,
) {
  return applyReviewed(client, userId, preview.revision, {
    type: "artist.merge",
    sourceArtistId: preview.removedArtist.id,
    targetArtistId: preview.retainedArtist.id,
    preserveCreditedAs,
  });
}

export async function getArtistSplitPreview(client: ClientContext, split: ArtistSplitRequest) {
  return ArtistSplitPreviewSchema.parse(
    unwrap(
      (await requestJson(client, "/manage/library/artist-split-preview", {
        method: "POST",
        body: JSON.stringify(split),
      })) as { ok: boolean; data?: unknown },
    ),
  );
}

export async function applyArtistSplit(
  client: ClientContext,
  userId: string,
  revision: number,
  split: ArtistSplitRequest,
) {
  return applyReviewed(client, userId, revision, { type: "artist.split", ...split });
}

/** Applies a command at the revision its preview was reviewed at; returns false on a conflict. */
async function applyReviewed(
  client: ClientContext,
  userId: string,
  baseRevision: number,
  command: LibraryCommand,
): Promise<boolean> {
  const envelope = LibraryCommandEnvelopeSchema.parse({
    commandId: uuidV7(),
    userId,
    baseRevision,
    createdAt: new Date().toISOString(),
    command,
  });
  const receipt = LibraryCommandReceiptSchema.parse(
    unwrap(
      (await requestJson(client, "/manage/library/commands", {
        method: "POST",
        body: JSON.stringify(envelope),
      })) as { ok: boolean; data?: unknown },
    ),
  );
  if (receipt.outcome === "conflict") {
    return false;
  }
  if (receipt.outcome !== "applied" && receipt.outcome !== "duplicate") {
    throw new LocalizedError(errorCodeMessage(receipt.errorCode));
  }
  return true;
}

export async function lookupEntityRedirect(
  client: ClientContext,
  entityType: EntityRedirectType,
  entityId: string,
): Promise<string | null> {
  if (!entityId) {
    return null;
  }
  try {
    const response = EntityRedirectResponseSchema.parse(
      await requestJson(
        client,
        `/library/redirects/${entityType}/${encodeURIComponent(entityId)}`,
        {
          cache: "no-store",
        },
      ),
    );
    return response.ok ? response.data.targetId : null;
  } catch {
    return null;
  }
}

let lastQueuedAt = 0;

/**
 * Enqueues a library mutation without sending it immediately. The UI reflects queued commands
 * optimistically (see `applyPendingCommands`), and `flushLibraryCommands` sends them in order.
 */
export async function enqueueLibraryCommand(
  client: ClientContext,
  userId: string,
  command: unknown,
): Promise<void> {
  const db = databaseFor(client, userId);
  const revision = (await db.state.get("sync"))?.revision ?? 0;
  const envelope = LibraryCommandEnvelopeSchema.parse({
    commandId: uuidV7(),
    userId,
    baseRevision: revision,
    // Commands flush in createdAt order, so ensure strictly monotonic timestamps.
    createdAt: new Date((lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1))).toISOString(),
    command: LibraryCommandSchema.parse(command),
  });
  await db.commands.put(envelope);
}

/**
 * Sends queued commands in order and pulls server updates. Commands rejected by the server are
 * dropped from the queue without blocking subsequent commands; the first rejection is thrown
 * after the remaining commands finish.
 */
export async function flushLibraryCommands(client: ClientContext, userId: string): Promise<number> {
  if (!browser || !navigator.onLine) {
    return 0;
  }
  const db = databaseFor(client, userId);
  let completed = 0;
  let refused: LocalizedError | null = null;
  try {
    for (const pending of await db.commands.orderBy("createdAt").toArray()) {
      const refusal = await sendLibraryCommand(client, userId, pending);
      if (refusal) {
        refused ??= refusal;
      } else {
        completed++;
      }
    }
    await followLibrary(client, userId);
  } catch (error) {
    // The rejected command has already been removed from the queue, so surface its error now.
    throw refused ?? error;
  }
  if (refused) {
    throw refused;
  }
  return completed;
}

/** Sends a single queued command and returns a LocalizedError if the server rejects it. */
async function sendLibraryCommand(
  client: ClientContext,
  userId: string,
  pending: LibraryCommandEnvelope,
): Promise<LocalizedError | null> {
  const db = databaseFor(client, userId);
  const candidate = { ...pending };
  for (let attempt = 0; ; attempt++) {
    let response: unknown;
    try {
      response = await requestJson(client, "/manage/library/commands", {
        method: "POST",
        body: JSON.stringify(candidate),
      });
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 400) {
        // The server rejected the payload schema (e.g. queued by an older app version); retrying will not help.
        await db.commands.delete(candidate.commandId);
        return new LocalizedError(
          msg`A change made offline could not be saved because Streamist was updated. Make the change again.`,
        );
      }
      throw error;
    }
    const receipt = LibraryCommandReceiptSchema.parse(
      unwrap(
        response as {
          ok: boolean;
          data?: unknown;
          error?: unknown;
        },
      ),
    );
    if (receipt.outcome === "applied" || receipt.outcome === "duplicate") {
      await db.commands.delete(candidate.commandId);
      return null;
    }
    if (receipt.outcome === "rejected") {
      await db.commands.delete(candidate.commandId);
      return new LocalizedError(errorCodeMessage(receipt.errorCode));
    }
    if (attempt > 0) {
      throw new LocalizedError(errorCodeMessage(receipt.errorCode));
    }
    await followLibrary(client, userId);
    candidate.baseRevision = (await db.state.get("sync"))?.revision ?? receipt.revision;
    await db.commands.put(candidate);
  }
}

/** Requests a short-lived URL for a server-streamed ZIP archive of tracks and collections. */
export async function createMediaArchive(
  client: ClientContext,
  request: CreateMediaArchiveRequest,
): Promise<MediaArchiveLink> {
  return unwrap(
    CreateMediaArchiveResponseSchema.parse(
      await requestJson(client, "/media/archives", {
        method: "POST",
        body: JSON.stringify(request),
      }),
    ),
  );
}

/** Temporary attachment URLs for `/media/...` paths, in request order. */
export async function createMediaLinks(
  client: ClientContext,
  paths: readonly string[],
): Promise<MediaLink[]> {
  const links: MediaLink[] = [];
  for (let start = 0; start < paths.length; start += 100) {
    const result = CreateMediaLinksResponseSchema.parse(
      await requestJson(client, "/media/links", {
        method: "POST",
        body: JSON.stringify({
          paths: paths.slice(start, start + 100),
        }),
      }),
    );
    links.push(...unwrap(result).links);
  }
  return links;
}

import { browser } from "$app/env";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import {
  ArtistsNamedResponseSchema,
  CreateMediaArchiveResponseSchema,
  CreateMediaLinksResponseSchema,
  EntityRedirectResponseSchema,
  GetJobResponseSchema,
  GetSessionResponseSchema,
  LibraryListResponseSchema,
  LibraryPartResponseSchema,
  LibraryRevisionResponseSchema,
  ListJobsResponseSchema,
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
import type { PublicLibraryEntity } from "@streamist/core/library";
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
import { EDIT_CONFLICT } from "@streamist/core/primitives";
import { z } from "zod";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, apiErrorMessage, errorCodeMessage } from "#lib/i18n.ts";
import {
  entitiesToEdit,
  pendingChanges,
  type PendingChanges,
} from "#lib/library/pending-commands.ts";
import {
  layoutRouteData,
  type LayoutRouteData,
  type ProfilesData,
} from "#lib/library/route-data.ts";
import { databaseFor, purgeUserDatabase } from "#lib/offline/db.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { watchStorage } from "#lib/storage-sync.ts";
import { purgeOfflineFiles } from "#platform/offline-store";

const LAST_SESSION_KEY = "streamist:last-session";

export class ApiRequestError extends LocalizedError {
  readonly status: number;
  /** Machine-readable error code, if the server gave one. */
  readonly code: string | undefined;

  constructor(status: number, message: MessageDescriptor, code?: string) {
    super(message);

    this.status = status;
    this.code = code;
  }
}

/** Whether the server refused to save an edit because something else was saved since it began. */
export function isEditConflict(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === EDIT_CONFLICT;
}

const ErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
  }),
});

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
    throw new ApiRequestError(
      response.status,
      message,
      ErrorBodySchema.safeParse(body).data?.error.code,
    );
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
      localStorage.removeItem(client.key(LAST_SESSION_KEY));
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
  localStorage.setItem(client.key(LAST_SESSION_KEY), JSON.stringify(session));
}

/** Invokes `changed` when another tab signs out or signs in to another account than `userId`. */
export function watchSignIn(client: ClientContext, userId: string, changed: () => void): void {
  watchStorage(client.key(LAST_SESSION_KEY), () => {
    if (savedSession(client)?.user.id !== userId) {
      changed();
    }
  });
}

function savedSession(client: ClientContext): Session | null {
  const saved = localStorage.getItem(client.key(LAST_SESSION_KEY));
  return saved
    ? unwrap(
        GetSessionResponseSchema.parse({
          ok: true,
          data: JSON.parse(saved),
        }),
      )
    : null;
}

/**
 * Builds initial layout route data for opening the app without the server, from the last cached
 * session and library snapshot.
 */
export async function cachedAppData(
  client: ClientContext,
  profiles: ProfilesData | null,
): Promise<LayoutRouteData | null> {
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
  return {
    ...layoutRouteData({
      session,
      librarySnapshot: {
        entities,
        revision: state.revision,
        profileId: client.profile,
      },
      profiles,
    }),
    disconnected: true,
  };
}

export async function getSystemReadiness(client: ClientContext) {
  return unwrap(
    SystemReadinessResponseSchema.parse(await requestJson(client, "/system/readiness")),
  );
}

/** Fetches a page of a list or search results along with its referenced entities. */
export async function readList(
  client: ClientContext,
  {
    kinds,
    q,
    in: collectionId,
    order,
    seed,
    before,
    skipNewest,
    offset,
    limit,
  }: LibraryListRequest,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    kinds: kinds.join(","),
    offset: String(offset),
    limit: String(limit),
    ...(q !== undefined && { q }),
    ...(collectionId && { in: collectionId }),
    ...(order && { order }),
    ...(seed && { seed }),
    ...(before && { before }),
    ...(skipNewest && { skipNewest: String(skipNewest) }),
  });
  return unwrap(
    LibraryListResponseSchema.parse(
      await requestJson(client, `/library/list?${String(params)}`, signal ? { signal } : {}),
    ),
  );
}

/** Fetches the library data for a view. */
export async function readPart(client: ClientContext, view: LibraryView, signal?: AbortSignal) {
  const params = new URLSearchParams({ view });
  return unwrap(
    LibraryPartResponseSchema.parse(
      await requestJson(client, `/library/part?${String(params)}`, signal ? { signal } : {}),
    ),
  );
}

/** Fetches entities by ID, along with their referenced entities or full contents. */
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

/** Lists the track IDs for a playback context in playback order. */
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

/** Finds albums or artists with names most similar to the given one. */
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

/** Finds artists matching any of the given names or aliases. */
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

/**
 * Syncs the library revision with the server. On native apps, the host updates its local copy
 * before responding. Active views learn of changes via `LibraryState.reload`.
 */
export async function followLibrary(client: ClientContext, userId: string): Promise<void> {
  const { revision } = unwrap(
    LibraryRevisionResponseSchema.parse(await requestJson(client, "/library/revision")),
  );
  await noteRevision(client, userId, revision);
}

/** Instructs the native app host to re-sync the library from scratch. */
export async function forgetLibraryCopy(client: ClientContext): Promise<void> {
  await requestJson(client, "/library/copy", {
    method: "DELETE",
  });
}

/**
 * Sends pending local edits to the native app host so they are reflected in queries. Returns false
 * if the host does not yet have a local library copy.
 */
export async function givePendingEdits(
  client: ClientContext,
  commands: readonly LibraryCommandEnvelope[],
): Promise<boolean> {
  let changed: PendingChanges = {
    entities: [],
    deleted: [],
  };
  if (commands.length > 0) {
    let stored;
    try {
      stored = unwrap(
        ReadEntitiesResponseSchema.parse(
          await requestJson(client, "/library/pending/entities", {
            method: "POST",
            body: JSON.stringify(entitiesToEdit(commands)),
          }),
        ),
      );
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 409) {
        return false;
      }
      throw error;
    }
    changed = pendingChanges(stored.entities, commands);
  }
  const answer = (await requestJson(client, "/library/pending", {
    method: "PUT",
    body: JSON.stringify(changed),
  })) as {
    data: {
      shown: boolean;
    };
  };
  return answer.data.shown;
}

/** Records the last known library revision on this device across all tabs. */
async function noteRevision(
  client: ClientContext,
  userId: string,
  revision: number,
): Promise<void> {
  const db = databaseFor(client, userId);
  await db.transaction("rw", db.state, async () => {
    const saved = await db.state.get("sync");
    if (saved?.revision === revision) {
      return;
    }
    await db.state.put({
      ...saved,
      key: "sync",
      userId,
      revision,
      updatedAt: new Date().toISOString(),
    });
  });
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
  localStorage.removeItem(client.key(LAST_SESSION_KEY));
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
  return {
    comment,
    lyrics,
  };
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
  const preview = ArtistMergePreviewSchema.parse(
    unwrap(
      (await requestJson(client, "/manage/library/artist-merge-preview", {
        method: "POST",
        body: JSON.stringify({
          sourceArtistId,
          targetArtistId,
          preserveCreditedAs,
        }),
      })) as {
        ok: boolean;
        data?: unknown;
      },
    ),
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
  return applyReviewed(client, userId, revision, {
    type: "artist.split",
    ...split,
  });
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

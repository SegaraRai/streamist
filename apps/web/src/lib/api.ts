import { browser, version } from "$app/env";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import {
  BootstrapResponseSchema,
  CreateMediaArchiveResponseSchema,
  CreateMediaLinksResponseSchema,
  EntityRedirectResponseSchema,
  GetJobResponseSchema,
  GetSessionResponseSchema,
  ListJobsResponseSchema,
  PullChangesResponseSchema,
  SystemReadinessResponseSchema,
  TrackDetailsResponseSchema,
  type CreateMediaArchiveRequest,
  type EntityRedirectType,
  type MediaArchiveLink,
  type MediaLink,
  type Session,
} from "@streamist/core/api";
import type { RetryJobRequest } from "@streamist/core/ingest";
import { entityKey, type PublicLibraryEntity } from "@streamist/core/library";
import {
  ArtistMergePreviewSchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  LibraryCommandSchema,
  type ArtistMergePreview,
  type LibraryCommandEnvelope,
} from "@streamist/core/management";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, apiErrorMessage, errorCodeMessage } from "#lib/i18n.ts";
import { layoutRouteData, type LayoutRouteData } from "#lib/library/route-data.ts";
import { databaseFor, purgeUserDatabase } from "#lib/offline/db.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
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

/** Keeps the session so that the app can open without a connection. */
export function rememberSession(client: ClientContext, session: Session): void {
  localStorage.setItem(client.key("streamist:last-session"), JSON.stringify(session));
}

function savedSession(client: ClientContext): Session | null {
  const saved = localStorage.getItem(client.key("streamist:last-session"));
  return saved
    ? unwrap(GetSessionResponseSchema.parse({ ok: true, data: JSON.parse(saved) }))
    : null;
}

/** What the server would render the app from, as this device last saw it. */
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
 * Whether the library saved on this device still only needs the changes since: this release saved
 * it, and the profile has shown the same part of the library ever since.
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

/** Reads the whole library, and keeps it on this device. */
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
 * Reads the whole library from the server without falling back to the local cache, replacing the
 * cached copy only once the new snapshot succeeds.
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
        entityType: entity.entityType,
        entityId: entity.id,
        value: entity,
        revision: entity.revision,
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

/** Brings the library saved on this device up to the server's. Tells whether anything changed. */
export async function pullChanges(client: ClientContext, userId: string): Promise<boolean> {
  // Another tab, or the page as it loads, may save a library while the server answers.
  let outrun = false;
  for (;;) {
    const pulled = await pullOnce(client, userId);
    if (pulled !== "outrun") {
      return pulled === "changed" || outrun;
    }
    outrun = true;
  }
}

/** Pulls once. An answer is "outrun" when the saved library is no longer the one it follows. */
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
        entityType: entity.entityType,
        entityId: entity.id,
        value: entity,
        revision: entity.revision,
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

/** The library revision saved on this device. */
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

/** Lets the server convert an import that waits for the computer which made it. */
export async function convertJobInCloud(client: ClientContext, jobId: string): Promise<void> {
  await requestJson(client, `/library/jobs/${encodeURIComponent(jobId)}/cloud`, {
    method: "POST",
  });
}

/** Removes a job from the import history, deleting the files it did not import. */
export async function removeJob(client: ClientContext, jobId: string): Promise<void> {
  await requestJson(client, `/library/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
  });
}

/** The long text of a track that the library snapshot leaves out. */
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

// A confirmed merge must never enter the offline queue, which rebases edits on conflict.
export async function applyArtistMerge(
  client: ClientContext,
  userId: string,
  preview: ArtistMergePreview,
  preserveCreditedAs = true,
) {
  const envelope = LibraryCommandEnvelopeSchema.parse({
    commandId: uuidV7(),
    userId,
    baseRevision: preview.revision,
    createdAt: new Date().toISOString(),
    command: {
      type: "artist.merge",
      sourceArtistId: preview.removedArtist.id,
      targetArtistId: preview.retainedArtist.id,
      preserveCreditedAs,
    },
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
 * Queues a change without sending it. The library shows queued changes at once (see
 * `applyPendingCommands`); `flushLibraryCommands` sends them in order.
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
    // The queue is sent in this order, so no two changes may share a moment.
    createdAt: new Date((lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1))).toISOString(),
    command: LibraryCommandSchema.parse(command),
  });
  await db.commands.put(envelope);
}

/**
 * Sends the queued changes in order, then takes over what changed on the server. A change the
 * server refuses leaves the queue without holding up the rest; the first refusal is thrown once
 * the others are sent.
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
    await pullChanges(client, userId);
  } catch (error) {
    // The refused change is already gone, so this is the only chance to tell.
    throw refused ?? error;
  }
  if (refused) {
    throw refused;
  }
  return completed;
}

/** Sends one queued change and returns why the server refused it, if it did. */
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
        // The server cannot read it, usually because another version of Streamist queued it.
        // Sending it again cannot help.
        await db.commands.delete(candidate.commandId);
        return new LocalizedError(
          msg`A change made offline could not be saved because Streamist was updated. Make the change again.`,
        );
      }
      throw error;
    }
    const receipt = LibraryCommandReceiptSchema.parse(
      unwrap(response as { ok: boolean; data?: unknown; error?: unknown }),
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
    await pullChanges(client, userId);
    candidate.baseRevision = (await db.state.get("sync"))?.revision ?? receipt.revision;
    await db.commands.put(candidate);
  }
}

/** A short-lived link to a ZIP archive of tracks and collections, streamed by the server. */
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

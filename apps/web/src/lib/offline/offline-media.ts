import { msg } from "@lingui/core/macro";
import { nativeOfflineBackend } from "@streamist/client/offline";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import type { Track } from "#lib/types.ts";

interface OfflineEntry {
  trackId: string;
  url: string;
  bytes: number;
  lastAccessedAt: number;
  localUrl?: string;
}

const maxOfflineBytes = 2_000_000_000;
const cacheName = (userId: string) => `streamist-media-${userId}`;
const indexKey = (client: ClientContext, userId: string) =>
  `streamist:offline-tracks:${client.profileKey(userId)}`;

function readEntries(
  client: ClientContext,
  userId: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): OfflineEntry[] {
  try {
    const parsed = JSON.parse(storage.getItem(indexKey(client, userId)) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter(
          (value): value is OfflineEntry =>
            typeof value === "object" &&
            value !== null &&
            typeof value.trackId === "string" &&
            typeof value.url === "string" &&
            typeof value.bytes === "number" &&
            typeof value.lastAccessedAt === "number",
        )
      : [];
  } catch {
    return [];
  }
}

export function readOfflineTrackIds(
  client: ClientContext,
  userId: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): string[] {
  return readEntries(client, userId, storage).map(({ trackId }) => trackId);
}

export function offlineTrackUrl(
  client: ClientContext,
  userId: string,
  trackId: string,
): string | undefined {
  const entry = readEntries(client, userId).find((candidate) => candidate.trackId === trackId);
  return entry?.localUrl ?? entry?.url;
}

export function cacheableMediaResponse(response: Response, bytes: number): Response {
  const headers = new Headers(response.headers);
  headers.delete("content-range");
  headers.set("content-length", String(bytes));
  return new Response(response.body, {
    status: 200,
    statusText: "OK",
    headers,
  });
}

export async function downloadTrack(
  client: ClientContext,
  userId: string,
  track: Track,
): Promise<void> {
  if (!track.audioUrl) {
    throw new LocalizedError(msg`This track has no playback version to save offline`);
  }
  const native = nativeOfflineBackend();
  if (native) {
    const result = await native.download(client.scope, userId, track.id, track.audioUrl);
    const entries = readEntries(client, userId).filter(({ trackId }) => trackId !== track.id);
    let used = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    for (const entry of entries.toSorted(
      (left, right) => left.lastAccessedAt - right.lastAccessedAt,
    )) {
      if (used + result.bytes <= maxOfflineBytes) {
        break;
      }
      await native.remove(client.scope, userId, entry.trackId);
      used -= entry.bytes;
      entries.splice(entries.indexOf(entry), 1);
    }
    if (used + result.bytes > maxOfflineBytes) {
      await native.remove(client.scope, userId, track.id);
      throw new LocalizedError(msg`Not enough offline storage is available`);
    }
    entries.push({
      trackId: track.id,
      url: track.audioUrl,
      localUrl: result.localUrl,
      bytes: result.bytes,
      lastAccessedAt: Date.now(),
    });
    localStorage.setItem(indexKey(client, userId), JSON.stringify(entries));
    return;
  }
  const response = await fetch(track.audioUrl, {
    credentials: "include",
    headers: { range: "bytes=0-" },
  });
  if (!response.ok) {
    throw new LocalizedError(msg`Could not save offline (${String(response.status)})`);
  }
  const cloned = response.clone();
  const bytes =
    Number(response.headers.get("content-length")) || (await cloned.arrayBuffer()).byteLength;
  const estimate = await navigator.storage?.estimate();
  const budget = Math.min(maxOfflineBytes, Math.floor((estimate?.quota ?? maxOfflineBytes) * 0.25));
  if (bytes > budget) {
    throw new LocalizedError(msg`Track is larger than the offline storage budget`);
  }

  const cache = await caches.open(cacheName(userId));
  const entries = readEntries(client, userId).filter(({ trackId }) => trackId !== track.id);
  let used = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of entries.toSorted(
    (left, right) => left.lastAccessedAt - right.lastAccessedAt,
  )) {
    if (used + bytes <= budget) {
      break;
    }
    await cache.delete(entry.url);
    used -= entry.bytes;
    entries.splice(entries.indexOf(entry), 1);
  }
  if (used + bytes > budget) {
    throw new LocalizedError(msg`Not enough offline storage is available`);
  }

  await cache.put(track.audioUrl, cacheableMediaResponse(response, bytes));
  entries.push({ trackId: track.id, url: track.audioUrl, bytes, lastAccessedAt: Date.now() });
  localStorage.setItem(indexKey(client, userId), JSON.stringify(entries));
  navigator.serviceWorker?.controller?.postMessage({ type: "OFFLINE_MEDIA_UPDATED", userId });
}

export async function removeTrackDownload(
  client: ClientContext,
  userId: string,
  track: Track,
): Promise<void> {
  const native = nativeOfflineBackend();
  if (native) {
    await native.remove(client.scope, userId, track.id);
  } else if (track.audioUrl) {
    await (await caches.open(cacheName(userId))).delete(track.audioUrl);
  }
  const entries = readEntries(client, userId).filter(({ trackId }) => trackId !== track.id);
  localStorage.setItem(indexKey(client, userId), JSON.stringify(entries));
}

export async function clearDownloads(client: ClientContext, userId: string): Promise<void> {
  const native = nativeOfflineBackend();
  if (native) {
    await native.clear(client.scope, userId);
  } else {
    await caches.delete(cacheName(userId));
  }
  localStorage.removeItem(indexKey(client, userId));
}

export async function offlineStorageUsage(client: ClientContext, userId: string): Promise<number> {
  return readEntries(client, userId).reduce((sum, entry) => sum + entry.bytes, 0);
}

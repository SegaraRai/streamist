/// <reference lib="webworker" />

import { version } from "$app/env";
import { immutable, assets } from "$app/manifest";

import { OFFLINE_PATH, VERSION_HEADER } from "#lib/offline/offline-page.ts";
import { rangeResponse } from "#lib/offline/range-response.ts";

const worker = self as unknown as ServiceWorkerGlobalScope;
const shellPrefix = "streamist-shell-";
const cacheName = `${shellPrefix}${version}`;
const accessCacheName = "streamist-media-access";
const assetPaths = new Set(
  [...immutable, ...assets].map(({ path: asset }) => (asset.startsWith("/") ? asset : `/${asset}`)),
);
const precacheConcurrency = 2;
let precachePromise: Promise<void> | null = null;
const mediaUrlsByClient = new Map<string, Set<string>>();

/** Stores the missing ones of `paths`, and tells whether all of them are stored now. */
async function storeAssets(cache: Cache, paths: readonly string[]): Promise<boolean> {
  let cursor = 0;
  let complete = true;
  const storeNext = async (): Promise<void> => {
    while (cursor < paths.length) {
      const path = paths[cursor++];
      if (!path || (await cache.match(path, { ignoreVary: true }))) {
        continue;
      }
      try {
        // Hashed names keep their content, so what an older release stored need not be fetched.
        const stored = path.startsWith("/_app/immutable/") ? await caches.match(path) : undefined;
        const response = stored ?? (await fetch(path));
        if (response.ok) {
          await cache.put(path, response);
        } else {
          complete = false;
        }
      } catch {
        // A missing or interrupted asset must not cancel the rest. The next page load retries.
        complete = false;
      }
    }
  };
  await Promise.all(Array.from({ length: precacheConcurrency }, storeNext));
  return complete;
}

/**
 * Stores everything the offline page needs to open any page. The offline page itself goes in
 * after that, so a cache that holds it is complete. The fonts, most of the size, follow, and only
 * then do the shells of older releases go.
 */
async function precacheShell(): Promise<void> {
  const cache = await caches.open(cacheName);
  const isFont = (path: string) => path.endsWith(".woff2");
  if (!(await cache.match(OFFLINE_PATH, { ignoreVary: true }))) {
    const page = await fetch(OFFLINE_PATH).catch(() => null);
    // A newer release may already be live, whose page needs assets this shell does not have.
    if (!page?.ok || page.headers.get(VERSION_HEADER) !== version) {
      return;
    }
    // Stillwind's stylesheet is not among the assets SvelteKit lists; every page links to it.
    const html = await page.clone().text();
    const styles = [...html.matchAll(/href="([^"]+\.css)"/gu)].map(
      ([, href]) => new URL(href!, new URL(OFFLINE_PATH, worker.location.origin)).pathname,
    );
    const required = [...assetPaths].filter((path) => !isFont(path));
    if (!(await storeAssets(cache, [...new Set([...required, ...styles])]))) {
      return;
    }
    await cache.put(OFFLINE_PATH, page);
  }
  await storeAssets(cache, [...assetPaths].filter(isFont));
  for (const key of await caches.keys()) {
    if (key.startsWith(shellPrefix) && key !== cacheName) {
      await caches.delete(key);
    }
  }
}

/** The offline page of this release or, until its shell is complete, of the one before. */
async function offlinePage(): Promise<Response | undefined> {
  const current = await (
    await caches.open(cacheName)
  ).match(OFFLINE_PATH, {
    ignoreVary: true,
  });
  return current ?? (await caches.match(OFFLINE_PATH, { ignoreVary: true }));
}

async function offlineNavigation(url: URL): Promise<Response> {
  const page = await offlinePage();
  if (!page) {
    return Response.error();
  }
  if (url.pathname === OFFLINE_PATH) {
    return page;
  }
  const target = `${url.pathname}${url.search}`;
  return Response.redirect(`${OFFLINE_PATH}?to=${encodeURIComponent(target)}`);
}

const accessKey = (clientId: string) => `/media-access/${encodeURIComponent(clientId)}`;

/** Keeps the allow-list of a page beyond this worker, which the browser stops when idle. */
async function storeMediaAccess(clientId: string, urls: readonly string[]): Promise<void> {
  const cache = await caches.open(accessCacheName);
  await cache.put(accessKey(clientId), Response.json(urls));
  const open = new Set(
    (await worker.clients.matchAll({ includeUncontrolled: true })).map(({ id }) => accessKey(id)),
  );
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url);
    if (!open.has(pathname) && pathname !== accessKey(clientId)) {
      await cache.delete(request);
    }
  }
}

async function mediaAccess(clientId: string): Promise<Set<string> | undefined> {
  const known = mediaUrlsByClient.get(clientId);
  if (known || !clientId) {
    return known;
  }
  const stored = await (await caches.open(accessCacheName)).match(accessKey(clientId));
  if (!stored) {
    return undefined;
  }
  const urls = new Set((await stored.json()) as string[]);
  // A list the page sent meanwhile is newer than the stored one.
  const newer = mediaUrlsByClient.get(clientId);
  if (newer) {
    return newer;
  }
  mediaUrlsByClient.set(clientId, urls);
  return urls;
}

/** How long a page that has just opened may take to send its allow-list. */
const accessTimeout = 5_000;
const accessWaiters = new Map<string, Set<() => void>>();

async function awaitMediaAccess(clientId: string): Promise<Set<string> | undefined> {
  await new Promise<void>((resolve) => {
    const waiters = accessWaiters.get(clientId) ?? new Set();
    accessWaiters.set(clientId, waiters.add(resolve));
    setTimeout(resolve, accessTimeout);
  });
  return mediaUrlsByClient.get(clientId);
}

async function mediaResponse(event: FetchEvent, url: URL): Promise<Response> {
  const savedResponse = async (allowedUrls: Set<string> | undefined) => {
    const saved = allowedUrls?.has(url.pathname)
      ? await caches.match(event.request, { ignoreVary: true })
      : undefined;
    return saved && rangeResponse(event.request.headers.get("range"), saved);
  };
  const allowedUrls = await mediaAccess(event.clientId);
  const saved = await savedResponse(allowedUrls);
  if (saved) {
    return saved;
  }
  try {
    // Without an allow-list for this exact browsing context, let the API authorize the request
    // instead of trusting a cache populated by another profile.
    return await fetch(event.request);
  } catch (error) {
    // Offline, a page shows its first artwork before it has sent its list.
    const late = allowedUrls
      ? undefined
      : await savedResponse(await awaitMediaAccess(event.clientId));
    if (late) {
      return late;
    }
    throw error;
  }
}

worker.addEventListener("install", () => {
  // Pre-caching every generated asset also downloads every split webfont and
  // route chunk during the first page load. Cache immutable assets lazily as
  // the browser actually requests them instead.
  void worker.skipWaiting();
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Earlier releases kept whole pages, with the library as it was when they were opened.
      for (const key of await caches.keys()) {
        if (key.startsWith("streamist-pages-")) {
          await caches.delete(key);
        }
      }
      await worker.clients.claim();
    })(),
  );
});

worker.addEventListener("message", (event) => {
  const message = event.data as { type?: string; urls?: unknown } | null;
  if (message?.type === "PRECACHE_SHELL") {
    precachePromise ??= precacheShell().finally(() => {
      precachePromise = null;
    });
    event.waitUntil(precachePromise);
    return;
  }
  if (message?.type === "PURGE_USER") {
    mediaUrlsByClient.clear();
    event.waitUntil(
      // Includes the allow-lists, which share the prefix.
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key.startsWith("streamist-media-"))
              .map((key) => caches.delete(key)),
          ),
        ),
    );
    return;
  }
  if (message?.type === "PROFILE_MEDIA_ACCESS" && Array.isArray(message.urls)) {
    const source = event.source;
    if (source && "id" in source) {
      const urls = message.urls.filter(
        (value): value is string => typeof value === "string" && value.startsWith("/media/"),
      );
      mediaUrlsByClient.set(source.id, new Set(urls));
      for (const resolve of accessWaiters.get(source.id) ?? []) {
        resolve();
      }
      accessWaiters.delete(source.id);
      event.waitUntil(storeMediaAccess(source.id, urls));
    }
  }
});

worker.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== worker.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/oauth/")
  ) {
    return;
  }
  if (url.pathname.startsWith("/media/")) {
    event.respondWith(mediaResponse(event, url));
    return;
  }
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(() => offlineNavigation(url)));
    return;
  }
  event.respondWith(
    caches.match(event.request, { ignoreVary: true }).then(async (cached) => {
      if (cached) {
        return cached;
      }
      const response = await fetch(event.request);
      if (response.ok && assetPaths.has(url.pathname)) {
        const cache = await caches.open(cacheName);
        await cache.put(event.request, response.clone());
      }
      return response;
    }),
  );
});

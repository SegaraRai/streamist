/// <reference lib="webworker" />

import { version } from "$app/env";
import { immutable, assets } from "$app/manifest";

const worker = self as unknown as ServiceWorkerGlobalScope;
const cacheName = `streamist-shell-${version}`;
const pageCacheName = `streamist-pages-${version}`;
const assetPaths = new Set(
  [...immutable, ...assets].map(({ path: asset }) => (asset.startsWith("/") ? asset : `/${asset}`)),
);
const precacheConcurrency = 2;
let precachePromise: Promise<void> | null = null;
const mediaUrlsByClient = new Map<string, Set<string>>();

async function precacheShell(): Promise<void> {
  if (precachePromise) {
    return precachePromise;
  }
  precachePromise = (async () => {
    const cache = await caches.open(cacheName);
    const pending = [...assetPaths];
    let cursor = 0;
    const cacheNext = async (): Promise<void> => {
      while (cursor < pending.length) {
        const path = pending[cursor++];
        if (!path || (await cache.match(path))) {
          continue;
        }
        try {
          const response = await fetch(path);
          if (response.ok) {
            await cache.put(path, response);
          }
        } catch {
          // A single missing or interrupted asset must not cancel the rest of
          // the offline shell. It will be retried on the next page load.
        }
      }
    };
    await Promise.all(Array.from({ length: precacheConcurrency }, cacheNext));
  })().finally(() => {
    precachePromise = null;
  });
  return precachePromise;
}

worker.addEventListener("install", () => {
  // Pre-caching every generated asset also downloads every split webfont and
  // route chunk during the first page load. Cache immutable assets lazily as
  // the browser actually requests them instead.
  void worker.skipWaiting();
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                (key.startsWith("streamist-shell-") && key !== cacheName) ||
                (key.startsWith("streamist-pages-") && key !== pageCacheName),
            )
            .map((key) => caches.delete(key)),
        ),
      ),
  );
  void worker.clients.claim();
});

worker.addEventListener("message", (event) => {
  const message = event.data as { type?: string; urls?: unknown } | null;
  if (message?.type === "PRECACHE_SHELL") {
    event.waitUntil(precacheShell());
    return;
  }
  if (message?.type === "PURGE_USER") {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter(
                (key) => key.startsWith("streamist-media-") || key.startsWith("streamist-pages-"),
              )
              .map((key) => caches.delete(key)),
          ),
        ),
    );
    return;
  }
  if (message?.type === "PROFILE_MEDIA_ACCESS" && Array.isArray(message.urls)) {
    const source = event.source;
    if (source && "id" in source) {
      mediaUrlsByClient.set(
        source.id,
        new Set(
          message.urls.filter(
            (value): value is string => typeof value === "string" && value.startsWith("/media/"),
          ),
        ),
      );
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
    const allowedUrls = mediaUrlsByClient.get(event.clientId);
    if (!allowedUrls?.has(url.pathname)) {
      // Without an allow-list for this exact browsing context, let the API
      // authorize the request instead of trusting a cache populated by another profile.
      event.respondWith(fetch(event.request));
      return;
    }
    event.respondWith(
      caches
        .match(event.request, { ignoreVary: true })
        .then((cached) => cached ?? fetch(event.request)),
    );
    return;
  }
  if (event.request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(event.request);
          if (response.ok) {
            try {
              const cache = await caches.open(pageCacheName);
              await cache.put(event.request, response.clone());
            } catch {
              // The online response remains usable even if a response with an
              // unsupported Vary header cannot be written to Cache Storage.
            }
          }
          return response;
        } catch {
          const cached = await caches.match(event.request);
          return cached ?? (await caches.match("/")) ?? Response.error();
        }
      })(),
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then(async (cached) => {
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

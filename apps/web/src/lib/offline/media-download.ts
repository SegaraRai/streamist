import {
  planMediaDownloads,
  type MediaQuality,
  type PublicLibraryEntity,
} from "@streamist/core/library";

import { createMediaArchive, createMediaLinks } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { startDownload } from "#lib/download.ts";

/** Saves the original or encoded file of a track or an image through a temporary signed URL. */
export async function saveMedia(
  client: ClientContext,
  entities: readonly PublicLibraryEntity[],
  ids: readonly string[],
  quality: MediaQuality,
): Promise<{ saved: number; missing: string[] }> {
  const plan = planMediaDownloads(entities, {
    ids,
    quality,
  });
  if (plan.items.length === 0) {
    return {
      saved: 0,
      missing: plan.missing,
    };
  }
  const links = await createMediaLinks(
    client,
    plan.items.map((item) => item.path),
  );
  for (const [index, link] of links.entries()) {
    if (index > 0) {
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    startDownload(link.url, link.filename);
  }
  return {
    saved: links.length,
    missing: plan.missing,
  };
}

/** Saves one stored file, such as a CUE sheet, by its media path. */
export async function saveMediaPath(client: ClientContext, path: string): Promise<void> {
  const [link] = await createMediaLinks(client, [path]);
  if (link) {
    startDownload(link.url, link.filename);
  }
}

/**
 * Saves tracks and collections as one ZIP archive, which the server streams straight to the
 * browser's download manager: albums and playlists in folders with their artwork, artists by
 * album.
 */
export async function exportArchive(
  client: ClientContext,
  ids: readonly string[],
  quality: MediaQuality,
): Promise<{ files: number; missing: string[] }> {
  const archive = await createMediaArchive(client, {
    ids: [...ids],
    quality,
  });
  startDownload(archive.url, archive.filename);
  return {
    files: archive.fileCount,
    missing: archive.missing,
  };
}

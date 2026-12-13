import { planMediaDownloads, type MediaQuality, type PublicLibraryEntity } from "@streamist/core";

import { createMediaLinks } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";

/**
 * Saves the original or encoded files of tracks, images or whole collections through
 * temporary signed URLs. Several files download one after another; browsers may ask once to
 * allow multiple downloads.
 */
export async function saveMedia(
  client: ClientContext,
  entities: readonly PublicLibraryEntity[],
  ids: readonly string[],
  quality: MediaQuality,
  options: { includeArtwork?: boolean } = {},
): Promise<{ saved: number; missing: string[] }> {
  const plan = planMediaDownloads(entities, {
    ids,
    quality,
    includeArtwork: options.includeArtwork ?? false,
  });
  if (plan.items.length === 0) {
    return { saved: 0, missing: plan.missing };
  }
  const links = await createMediaLinks(
    client,
    plan.items.map((item) => item.path),
  );
  for (const [index, link] of links.entries()) {
    if (index > 0) {
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    const anchor = document.createElement("a");
    anchor.href = link.url;
    anchor.download = link.filename;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }
  return { saved: links.length, missing: plan.missing };
}

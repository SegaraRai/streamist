import { goto } from "$app/navigation";
import { page } from "$app/state";

import { collectionPath } from "#lib/library/collection-ref.ts";
import type { AppState } from "#lib/state.svelte.ts";

/**
 * Moves from the page of a collection that no longer exists to the one that replaced it. Stays on
 * any other page, such as search results whose menu started the merge or split.
 */
export async function followReplacement(
  app: AppState,
  goneId: string,
  replacement: { kind: "album" | "artist"; id: string },
): Promise<void> {
  if (page.params.id === goneId) {
    await goto(app.client.href(collectionPath(replacement)), {
      replace: true,
    });
  }
}

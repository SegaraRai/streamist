import { goto } from "$app/navigation";
import { page } from "$app/state";
import { msg } from "@lingui/core/macro";

import { errorMessage } from "#lib/i18n.ts";
import type { AppState } from "#lib/state.svelte.ts";

/**
 * Deletes a collection. Its own page is left for `list` first, because it has nothing to show from
 * the moment the collection is gone; a list it is deleted from stays.
 */
export async function deleteAndLeave(
  app: AppState,
  id: string,
  list: "/albums" | "/artists" | "/playlists",
  remove: (id: string) => Promise<void>,
): Promise<void> {
  if (page.params.id !== id) {
    await remove(id);
    return;
  }
  await goto(app.client.href(list));
  try {
    await remove(id);
  } catch (error) {
    // The dialog that would say so went away with the page.
    app.error = errorMessage(error, msg`Could not complete this action.`);
  }
}

import { goto } from "$app/navigation";
import { page } from "$app/state";
import { msg } from "@lingui/core/macro";

import { errorMessage } from "#lib/i18n.ts";
import type { AppState } from "#lib/state.svelte.ts";

/**
 * Deletes a collection. When invoked from the collection's own detail page, navigates back to
 * `list` first so the page does not render a missing entity; when invoked from a list page, stays
 * on the current route.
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
    // Surface the error in app state since the originating dialog unmounted on navigation.
    app.error = errorMessage(error, msg`Could not complete this action.`);
  }
}

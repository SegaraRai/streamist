import { goto } from "$app/navigation";
import type { EntityRedirectType } from "@streamist/core/api";

import { lookupEntityRedirect } from "#lib/api.ts";
import { collectionPath, type CollectionSubpage } from "#lib/library/collection-ref.ts";
import type { AppState } from "#lib/state.svelte.ts";

/**
 * Watches a collection detail route and follows a server-recorded merge redirect when the
 * requested ID is absent from the loaded library snapshot.
 */
export function useCollectionRedirect(
  app: AppState,
  options: {
    entityType: EntityRedirectType;
    id: () => string;
    missing: () => boolean;
    suffix?: CollectionSubpage;
  },
) {
  let checking = $state(false);
  let checkedId = $state<string | null>(null);

  $effect(() => {
    const id = options.id();
    if (!options.missing() || !id) {
      checking = false;
      checkedId = null;
      return undefined;
    }
    if (checkedId === id) {
      return undefined;
    }
    let cancelled = false;
    checking = true;
    void (async () => {
      const targetId = await lookupEntityRedirect(app.client, options.entityType, id);
      if (cancelled) {
        return;
      }
      checkedId = id;
      if (targetId && targetId !== id) {
        // Refresh the local snapshot if the merge happened on another device or via CLI.
        if (!app.library.remote && !app.library.collectionById(options.entityType, targetId)) {
          await app.sync().catch(() => {});
          if (cancelled) {
            return;
          }
        }
        const suffix = options.suffix ?? "";
        void goto(
          app.client.href(
            collectionPath(
              {
                kind: options.entityType,
                id: targetId,
              },
              suffix,
            ),
          ),
          { replace: true },
        );
        return;
      }
      checking = false;
    })();
    return () => {
      cancelled = true;
    };
  });

  return {
    get checking() {
      return checking;
    },
  };
}

import { goto } from "$app/navigation";
import type { EntityRedirectType } from "@streamist/core/api";
import { untrack } from "svelte";

import { lookupEntityRedirect } from "#lib/api.ts";
import { collectionPath, type CollectionSubpage } from "#lib/library/collection-ref.ts";
import { Loaded } from "#lib/loading/loaded.svelte.ts";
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
  /** What was looked up last, and whether it led on to another page. */
  const looked = new Loaded<{ id: string; moved: boolean }>();
  const wanted = $derived(options.missing() ? options.id() : "");

  /** Refreshes the local snapshot if the merge happened on another device or via CLI. */
  async function follow(id: string, signal: AbortSignal) {
    const targetId = await lookupEntityRedirect(app.client, options.entityType, id);
    if (!targetId || targetId === id) {
      return {
        id,
        moved: false,
      };
    }
    if (!app.library.remote && !app.library.collectionById(options.entityType, targetId)) {
      await app.sync().catch(() => {});
    }
    if (!signal.aborted) {
      const target = collectionPath(
        {
          kind: options.entityType,
          id: targetId,
        },
        options.suffix ?? "",
      );
      void goto(app.client.href(target), {
        replace: true,
      });
    }
    return {
      id,
      moved: true,
    };
  }

  $effect(() => {
    const id = wanted;
    untrack(() => {
      if (id) {
        void looked.load((signal) => follow(id, signal));
      } else {
        looked.clear();
      }
    });
    return () => {
      looked.clear();
    };
  });

  return {
    /** Whether it is still to be told that there is nothing here, from the moment it is missing. */
    get checking(): boolean {
      const { state } = looked;
      return (
        wanted !== "" &&
        !(state.status === "ready" && !state.value.moved && state.value.id === wanted)
      );
    },
  };
}

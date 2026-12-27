import { page } from "$app/state";
import { onMount } from "svelte";

import { instanceOrigin, renderedInstanceOrigin } from "#platform/client";

import { useApp } from "./state.svelte.ts";

/**
 * Returns the reactive server origin for the current account. Starts as null in native apps
 * until resolved on mount.
 */
export function useInstanceOrigin(): { readonly current: string | null } {
  const { client } = useApp();
  let current = $state(renderedInstanceOrigin(page.url));
  onMount(() => {
    instanceOrigin(client).then(
      (value) => {
        current = value;
      },
      (error: unknown) => {
        console.error("The server's address is unavailable", error);
      },
    );
  });
  return {
    get current() {
      return current;
    },
  };
}

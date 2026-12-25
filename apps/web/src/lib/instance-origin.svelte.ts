import { page } from "$app/state";
import { onMount } from "svelte";

import { instanceOrigin, renderedInstanceOrigin } from "#platform/client";

import { useApp } from "./state.svelte.ts";

/**
 * The origin of the server the page's account belongs to, for a component to show or link to. Null
 * until it is known, which in an app is only after the first render.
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

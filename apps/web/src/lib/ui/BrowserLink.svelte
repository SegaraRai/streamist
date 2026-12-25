<script lang="ts">
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { useInstanceOrigin } from "#lib/instance-origin.svelte.ts";

  let {
    path,
    children,
  }: {
    /** The page of the website, without the account and profile that an app's own paths name. */
    path: string;
    children: Snippet;
  } = $props();

  const instance = useInstanceOrigin();

  const origin = $derived(instance.current);
</script>

<!--
  Opens a page of the server's website in the system browser, from an app that signs in with a token
  and so cannot do everything itself. The native host sends every web link there.
-->
{#if origin}
  <a
    {...style("flex-none button-secondary button-fit max-split:self-start")}
    href={new URL(path, origin).href}
    target="_blank"
    rel="noreferrer"
  >
    {@render children()}
    <span {...style("icon-lucide--external-link flex-none")} aria-hidden="true"></span>
  </a>
{/if}

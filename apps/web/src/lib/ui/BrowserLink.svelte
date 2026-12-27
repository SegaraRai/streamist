<script lang="ts">
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { useInstanceOrigin } from "#lib/instance-origin.svelte.ts";

  let {
    path,
    children,
  }: {
    /** Web route path relative to the instance origin (without native account/profile prefixes). */
    path: string;
    children: Snippet;
  } = $props();

  const instance = useInstanceOrigin();

  const origin = $derived(instance.current);
</script>

<!--
  Opens a page on the instance's web UI in the system browser for actions not permitted with a
  native app OAuth token. The native host intercepts `_blank` web links and opens them externally.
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

<script lang="ts">
  import type { Snippet } from "svelte";

  import { appearance, type Loadable } from "./load.ts";
  import LoadFailed from "./LoadFailed.svelte";
  import LoadNote from "./LoadNote.svelte";

  let {
    of,
    loading,
    children,
  }: {
    of: Loadable;
    /** Stands for it while it is on its way. */
    loading?: Snippet;
    /** Shown once there is something. */
    children?: Snippet;
  } = $props();

  const looks = $derived(appearance(of.state));
</script>

{#if looks === "waiting"}
  {@render loading?.()}
{:else if looks === "failed"}
  <LoadFailed onretry={() => of.retry()} />
{:else}
  {#if looks === "outdated"}
    <LoadNote onretry={() => of.retry()} />
  {/if}
  {@render children?.()}
{/if}

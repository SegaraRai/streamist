<script lang="ts" generics="T, Part">
  import type { Snippet } from "svelte";

  import { appearance, shown, type Loadable } from "./load.ts";
  import LoadFailed from "./LoadFailed.svelte";
  import LoadNote from "./LoadNote.svelte";

  let {
    of,
    loading,
    children,
  }: {
    of: Loadable<T, Part>;
    /** Placeholder snippet rendered while loading. */
    loading?: Snippet;
    /** Content snippet rendered once data is available. */
    children?: Snippet<[T | Part]>;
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
  {@render children?.(shown(of.state) as T | Part)}
{/if}

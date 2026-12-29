<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { appearance, type Loadable } from "./load.ts";
  import LoadNote from "./LoadNote.svelte";

  let {
    of,
    rows = 0,
  }: {
    /** Renders loading placeholders for a list, or an error state with retry if loading failed. */
    of: Loadable;
    /** Expected item count, if known, to reserve layout space. */
    rows?: number | undefined;
  } = $props();

  const looks = $derived(appearance(of.state));
</script>

{#if looks === "waiting" && rows > 0}
  <span {...style("sr-only")} role="status">
    {$t`Loading…`}
  </span>
  {#each { length: rows }}
    <div {...style("item-row")} aria-hidden="true">
      <span {...style("item-row-icon")}>
        <span {...style("size-[1em] bg-raised rounded-sm")}></span>
      </span>
      <span {...style("h-3 w-40 max-w-1/2 bg-raised rounded-full")}></span>
    </div>
  {/each}
{:else if looks === "waiting"}
  <p {...style("item-list-empty")} role="status">
    {$t`Loading…`}
  </p>
{:else if looks === "failed"}
  <p {...style("item-list-empty")} role="status">
    {$t`Could not load this list.`}
    <button {...style("ms-2 underline link-muted")} type="button" onclick={() => of.retry()}>
      {$t`Try again`}
    </button>
  </p>
{:else if looks === "outdated"}
  <LoadNote onretry={() => of.retry()} />
{/if}

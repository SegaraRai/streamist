<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { appearance, type Loadable } from "./load.ts";
  import LoadNote from "./LoadNote.svelte";

  let {
    of,
    rows,
  }: {
    of: Loadable;
    /** How many items are expected. */
    rows: number;
  } = $props();

  const looks = $derived(appearance(of.state));
</script>

<!-- Stands for menu items that are on their way, or tells that they could not be read. -->
{#if looks === "failed"}
  <p {...style("px-3 py-2 text-sm text-muted")} role="status">
    {$t`Could not load this list.`}
  </p>
  <button
    {...style("action-menu-item")}
    type="button"
    onclick={(event) => {
      // Choosing an item closes the menu, which is to show what comes.
      event.stopPropagation();
      of.retry();
    }}
  >
    <span {...style("icon-lucide--rotate-cw")}></span>
    {$t`Try again`}
  </button>
{:else if looks === "waiting"}
  <span {...style("sr-only")} role="status">
    {$t`Loading…`}
  </span>
  {#each { length: rows }, index}
    <div {...style("pointer-events-none action-menu-item")} aria-hidden="true">
      <span {...style("size-[1em] flex-none bg-raised rounded-sm")}></span>
      <span {...style("flex h-lh flex-1 items-center")}>
        <span {...style("h-2.5 w-32 bg-raised rounded-full", index % 2 === 1 && "w-24")}></span>
      </span>
    </div>
  {/each}
{:else if looks === "outdated"}
  <LoadNote onretry={() => of.retry()} />
{/if}

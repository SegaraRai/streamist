<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  let {
    rows,
    failed = false,
  }: {
    /** How many items are expected. */
    rows: number;
    failed?: boolean;
  } = $props();
</script>

<!-- Stands for menu items that are on their way, or tells that they could not be read. -->
{#if failed}
  <p {...style("px-3 py-2 text-sm text-muted")} role="status">
    {$t`Could not load this list.`}
  </p>
{:else}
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
{/if}

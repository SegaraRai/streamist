<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { appearance, type Loadable } from "./load.ts";
  import LoadNote from "./LoadNote.svelte";

  let {
    of,
  }: {
    /** Stands for the items of a list that is not there, and tells if it could not be read. */
    of: Loadable;
  } = $props();

  const looks = $derived(appearance(of.state));
</script>

{#if looks === "waiting"}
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

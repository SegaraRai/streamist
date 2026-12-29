<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import type { Loadable } from "./load.ts";

  /** Status message displayed beside form buttons while the form is loading or failed to load. */
  let {
    of,
  }: {
    of: Loadable;
  } = $props();
</script>

{#if of.state.status === "loading"}
  <span {...style("mr-auto self-center text-sm text-muted")} role="status">
    {$t`Loading…`}
  </span>
{/if}

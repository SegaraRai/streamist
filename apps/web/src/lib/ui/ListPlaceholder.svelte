<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  /** Whether the list failed to load, rather than still loading. */
  let { failed, onretry }: { failed: boolean; onretry?: () => void } = $props();
</script>

<p {...style("item-list-empty")}>
  {failed ? $t`Could not load this list.` : $t`Loading…`}
  {#if failed && onretry}
    <button {...style("ms-2 underline link-muted")} type="button" onclick={onretry}>
      {$t`Try again`}
    </button>
  {/if}
</p>

<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  /** Whether the list failed to load, rather than still loading. */
  let { failed }: { failed: boolean } = $props();
</script>

<p {...style("item-list-empty")}>
  {failed ? $t`Could not load this list.` : $t`Loading…`}
</p>

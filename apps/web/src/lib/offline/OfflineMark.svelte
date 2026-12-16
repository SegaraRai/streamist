<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  let { trackId }: { trackId: string } = $props();
</script>

{#if app.offline.isSaved(trackId)}
  <span
    {...style("icon-lucide--circle-arrow-down flex-none text-xs text-accent-text")}
    role="img"
    aria-label={$t`Saved offline`}
    title={$t`Saved offline`}
  ></span>
{:else if app.offline.isWaiting(trackId)}
  <span
    {...style("icon-lucide--circle-dashed flex-none text-xs text-muted")}
    role="img"
    aria-label={$t`Waiting to be saved offline`}
    title={$t`Waiting to be saved offline`}
  ></span>
{/if}

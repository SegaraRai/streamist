<script lang="ts">
  import { t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
</script>

{#if app.playbackTarget === "tab"}
  <span {...style("flex min-w-0 items-center gap-1 text-accent-text text-xs")}>
    <span {...style("icon-lucide--speaker flex-none")}></span>
    <span {...style("truncate")}>
      {$t`Playing in another tab on this device`}
    </span>
  </span>
{:else if app.playbackRemoteDevice}
  <span {...style("flex min-w-0 items-center gap-1 text-accent-text text-xs")}>
    <span {...style("icon-lucide--speaker flex-none")}></span>
    <span {...style("truncate")}>
      <Trans>
        Playing on <strong>{app.playbackRemoteDevice.name}</strong>
      </Trans>
    </span>
  </span>
{/if}

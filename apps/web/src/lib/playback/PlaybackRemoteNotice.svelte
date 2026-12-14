<script lang="ts">
  import { t, Trans } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  let { class: className, style: inline }: StyleProps = $props();

  const app = useApp();
</script>

{#if app.player.hub.target === "tab"}
  <span
    {...style(
      "flex min-w-0 items-center gap-1 text-accent-text text-xs",
      style.forward({ class: className, style: inline }),
    )}
  >
    <span {...style("icon-lucide--speaker flex-none")}></span>
    <span {...style("truncate")}>
      {$t`Playing in another tab on this device`}
    </span>
  </span>
{:else if app.player.hub.remoteDevice}
  <span
    {...style(
      "flex min-w-0 items-center gap-1 text-accent-text text-xs",
      style.forward({ class: className, style: inline }),
    )}
  >
    <span {...style("icon-lucide--speaker flex-none")}></span>
    <span {...style("truncate")}>
      <Trans>
        Playing on <strong>{app.player.hub.remoteDevice.name}</strong>
      </Trans>
    </span>
  </span>
{/if}

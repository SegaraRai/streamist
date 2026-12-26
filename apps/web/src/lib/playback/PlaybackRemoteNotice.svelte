<script lang="ts">
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  let {
    icon = true,
    class: className,
    style: inline,
  }: StyleProps & {
    icon?: boolean;
  } = $props();

  const app = useApp();
</script>

{#if app.player.hub.target === "tab"}
  <span
    {...style(
      "flex min-w-0 items-center gap-1 text-xs text-accent-text",
      style.forward({ class: className, style: inline ?? null }),
    )}
  >
    {#if icon}
      <span {...style("icon-lucide--speaker flex-none")}></span>
    {/if}
    <span {...style("truncate")}>
      {$t`Playing in another tab on this device`}
    </span>
  </span>
{:else if app.player.hub.remoteDevice}
  <span
    {...style(
      "flex min-w-0 items-center gap-1 text-xs text-accent-text",
      style.forward({ class: className, style: inline ?? null }),
    )}
  >
    {#if icon}
      <span {...style("icon-lucide--speaker flex-none")}></span>
    {/if}
    <span {...style("truncate")}>
      <Trans>
        Playing on <strong>{app.player.hub.remoteDevice.name}</strong>
      </Trans>
    </span>
  </span>
{/if}

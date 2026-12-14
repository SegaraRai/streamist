<script lang="ts">
  import { t, Trans } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  let { class: className, style: inline }: StyleProps = $props();

  const app = useApp();
</script>

{#if app.playbackTarget === "tab"}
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
{:else if app.playbackRemoteDevice}
  <span
    {...style(
      "flex min-w-0 items-center gap-1 text-accent-text text-xs",
      style.forward({ class: className, style: inline }),
    )}
  >
    <span {...style("icon-lucide--speaker flex-none")}></span>
    <span {...style("truncate")}>
      <Trans>
        Playing on <strong>{app.playbackRemoteDevice.name}</strong>
      </Trans>
    </span>
  </span>
{/if}

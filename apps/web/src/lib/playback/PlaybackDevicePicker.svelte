<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";

  let {
    id = "playback-devices",
    placement = "below",
  }: {
    id?: string;
    placement?: "below" | "above";
  } = $props();

  const app = useApp();

  const others = $derived(
    app.player.hub.devices.filter(({ deviceId }) => deviceId !== app.player.hub.deviceId),
  );
  const remote = $derived(app.player.hub.target !== "local");
</script>

<ActionMenu {id} {placement} label={$t`Devices`} triggerStyle={style(remote && "text-accent-text")}>
  {#snippet trigger()}
    <span {...style(remote ? "icon-lucide--speaker" : "icon-lucide--monitor-speaker", "text-xl")}
    ></span>
  {/snippet}
  <div {...style("grid w-72 gap-1 touch:w-full")}>
    <p {...style("px-2 pt-1 pb-2 text-xs text-muted font-semibold")}>
      {$t`Play on`}
    </p>
    <button
      {...style(
        "flex p-2 items-center gap-3 text-left rounded-ui-sm hover:bg-hover",
        "aria-current:text-accent-text",
      )}
      type="button"
      aria-current={app.player.hub.target === "remote" ? undefined : "true"}
      onclick={() => {
        const self = app.player.hub.deviceId;
        if (self) {
          void app.player.transfer(self);
        }
      }}
    >
      <span {...style("icon-lucide--monitor-speaker flex-none text-lg")}></span>
      <span {...style("grid min-w-0")}>
        <span {...style("truncate font-medium")}>
          {$t`This device`}
        </span>
        <span {...style("truncate text-xs text-muted")}>
          {app.player.hub.target === "tab"
            ? $t`Playing in another tab on this device`
            : app.player.deviceName}
        </span>
      </span>
    </button>
    {#each others as device (device.deviceId)}
      <button
        {...style(
          "flex p-2 items-center gap-3 text-left rounded-ui-sm hover:bg-hover",
          "disabled:opacity-50 aria-current:text-accent-text",
        )}
        type="button"
        disabled={!device.canPlay}
        aria-current={device.active ? "true" : undefined}
        onclick={() => {
          void app.player.transfer(device.deviceId);
        }}
      >
        <span
          {...style(
            "flex-none text-lg",
            {
              web: "icon-lucide--monitor",
              windows: "icon-lucide--laptop",
              android: "icon-lucide--smartphone",
              cli: "icon-lucide--terminal",
            }[device.kind],
          )}
        ></span>
        <span {...style("grid min-w-0")}>
          <span {...style("truncate font-medium")}>
            {device.name}
          </span>
          {#if device.active}
            <span {...style("text-xs")}>
              {$t`Playing`}
            </span>
          {/if}
        </span>
      </button>
    {/each}
    {#if app.player.hub.accountConnection !== "connected"}
      <p {...style("px-2 py-1 text-xs text-muted")}>
        {app.player.hub.accountConnection === "connecting"
          ? $t`Connecting to your other devices…`
          : $t`Not connected to your other devices.`}
      </p>
    {:else if others.length === 0}
      <p {...style("px-2 py-1 text-xs text-muted")}>
        {$t`Open Streamist on another device to play there or control it from here.`}
      </p>
    {/if}
  </div>
</ActionMenu>

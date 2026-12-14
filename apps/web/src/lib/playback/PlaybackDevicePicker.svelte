<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import Slider from "#lib/ui/Slider.svelte";

  let {
    id = "playback-devices",
    placement = "below",
  }: {
    id?: string;
    placement?: "below" | "above";
  } = $props();

  const app = useApp();

  const others = $derived(
    app.playbackDevices.filter(({ deviceId }) => deviceId !== app.thisPlaybackDeviceId),
  );
  const remote = $derived(app.playbackTarget !== "local");
</script>

<ActionMenu {id} {placement} label={$t`Devices`} triggerStyle={style(remote && "text-accent-text")}>
  {#snippet trigger()}
    <span {...style(remote ? "icon-lucide--speaker" : "icon-lucide--monitor-speaker", "text-xl")}
    ></span>
  {/snippet}
  <div {...style("grid w-72 gap-1")}>
    <p {...style("px-2 pt-1 pb-2 text-muted text-xs font-bold tracking-widest uppercase")}>
      {$t`Play on`}
    </p>
    <button
      {...style(
        "flex p-2 items-center gap-3 text-left rounded-ui-sm hover:bg-hover",
        "aria-current:text-accent-text",
      )}
      type="button"
      aria-current={app.playbackTarget === "local" ? "true" : undefined}
      onclick={() => {
        const self = app.thisPlaybackDeviceId;
        if (self) {
          void app.transferPlayback(self);
        }
      }}
    >
      <span {...style("icon-lucide--monitor-speaker flex-none text-lg")}></span>
      <span {...style("grid min-w-0")}>
        <span {...style("truncate font-medium")}>
          {$t`This device`}
        </span>
        <span {...style("truncate text-muted text-xs")}>
          {app.playbackTarget === "tab"
            ? $t`Playing in another tab on this device`
            : app.playbackDeviceName}
        </span>
      </span>
    </button>
    {#each others as device (device.deviceId)}
      <div {...style("grid gap-1 rounded-ui-sm")}>
        <button
          {...style(
            "flex p-2 items-center gap-3 text-left rounded-ui-sm hover:bg-hover",
            "disabled:opacity-50 aria-current:text-accent-text",
          )}
          type="button"
          disabled={!device.canPlay}
          aria-current={device.active ? "true" : undefined}
          onclick={() => {
            void app.transferPlayback(device.deviceId);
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
        {#if device.canPlay && device.volume !== null}
          <Slider
            {...style("mx-2 mb-1")}
            label={$t`Volume of ${device.name}`}
            value={device.volume}
            max={1}
            step={0.01}
            onchange={(value) => {
              app.setDeviceVolume(device.deviceId, value);
            }}
          />
        {/if}
      </div>
    {/each}
    {#if app.playbackConnection !== "connected"}
      <p {...style("px-2 py-1 text-muted text-xs")}>
        {app.playbackConnection === "connecting"
          ? $t`Connecting to your other devices…`
          : $t`Not connected to your other devices.`}
      </p>
    {:else if others.length === 0}
      <p {...style("px-2 py-1 text-muted text-xs")}>
        {$t`Open Streamist on another device to play there or control it from here.`}
      </p>
    {/if}
  </div>
</ActionMenu>

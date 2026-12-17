<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import MediaFolderRow from "#lib/offline/MediaFolderRow.svelte";
  import { formatBytes } from "#lib/offline/offline-space.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { platform } from "#platform/client";

  import { useSettingsFeedback } from "./feedback.svelte.ts";
  import SettingsSection from "./SettingsSection.svelte";

  const app = useApp();
  const feedback = useSettingsFeedback();
  const bytes = (value: number) => formatBytes(value, app.user?.locale);

  let clearDialog = $state<HTMLDialogElement>();
  /**
   * What this browser may still store, as it estimates it; the apps keep music in a folder whose
   * free space the page does not read, so they show none.
   */
  let deviceFree = $state<number | null>(null);
  $effect(() => {
    // Saving or removing music changes it.
    void app.offline.bytes;
    if (platform !== "web" || !("storage" in navigator) || !navigator.storage.estimate) {
      return;
    }
    navigator.storage.estimate().then(
      ({ quota, usage: used }) => {
        deviceFree = quota === undefined ? null : Math.max(0, quota - (used ?? 0));
      },
      () => {
        deviceFree = null;
      },
    );
  });
</script>

<SettingsSection
  id="offline"
  title={$t`Offline & storage`}
  description={$t`Your library is always kept on this device. Save music offline from its action menu.`}
>
  <div {...style("settings-list")}>
    <div {...style("settings-row")}>
      <span {...style("settings-icon")}>
        <span {...style("icon-lucide--hard-drive")}></span>
      </span>
      <div {...style("settings-row-content")}>
        <strong>
          {$t`This device`}
        </strong>
        <p {...style("tabular-nums settings-row-description")}>
          {deviceFree === null
            ? $t`${app.formatCount(app.offline.count)} tracks saved offline · ${bytes(app.offline.bytes)}`
            : $t`${app.formatCount(app.offline.count)} tracks saved offline · ${bytes(app.offline.bytes)} · ${bytes(deviceFree)} free`}
        </p>
        {#if deviceFree !== null}
          <!-- The share of what this device could still hold that saved music takes. -->
          <div
            {...style("overflow-hidden mt-2 h-1.5 max-w-sm bg-line rounded-full")}
            aria-hidden="true"
          >
            <div
              {...style("h-full w-(--share) bg-accent rounded-full", {
                "--share": `${Math.min(100, (app.offline.bytes / Math.max(1, app.offline.bytes + deviceFree)) * 100)}%`,
              })}
            ></div>
          </div>
        {/if}
      </div>
    </div>
    {#if app.offline.progress}
      {@const { done, total } = app.offline.progress}
      <div {...style("settings-row")}>
        <span {...style("settings-icon")}>
          <span {...style("icon-lucide--download")}></span>
        </span>
        <div {...style("settings-row-content")}>
          <strong>
            {$t`Saving offline`}
          </strong>
          <p {...style("tabular-nums settings-row-description")}>
            {app.online
              ? $t`${app.formatCount(done)} of ${app.formatCount(total)} tracks saved`
              : $t`${app.formatCount(done)} of ${app.formatCount(total)} tracks saved. The rest follow when you are online.`}
          </p>
        </div>
        <button
          {...style("button-secondary button-fit")}
          type="button"
          onclick={() => {
            void app.offline.cancel();
          }}
        >
          {$t`Stop`}
        </button>
      </div>
    {/if}
    <MediaFolderRow />
    <div {...style("settings-row")}>
      <span {...style("settings-icon")}>
        <span {...style("icon-lucide--trash-2")}></span>
      </span>
      <div {...style("settings-row-content")}>
        <strong>
          {$t`Remove all offline copies`}
        </strong>
        <p {...style("settings-row-description")}>
          {$t`Frees ${bytes(app.offline.bytes)}. Your library stays on this device.`}
        </p>
      </div>
      <button
        {...style("button-danger button-fit")}
        type="button"
        disabled={app.offline.count === 0 && app.offline.bytes === 0}
        onclick={() => {
          clearDialog?.showModal();
        }}
      >
        {$t`Remove`}
      </button>
    </div>
  </div>
</SettingsSection>

<ConfirmDialog
  bind:element={clearDialog}
  labelledby="clear-downloads-title"
  title={$t`Remove offline copies?`}
  message={$t`Tracks saved offline are removed from this device. They stay in your library.`}
  confirmLabel={$t`Clear`}
  danger
  onconfirm={async () => {
    await feedback.run(() => app.offline.clear(), msg`Offline copies removed`);
  }}
/>

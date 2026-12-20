<script lang="ts">
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatBytes } from "#lib/format.ts";
  import MediaFolderRow from "#lib/offline/MediaFolderRow.svelte";
  import {
    OFFLINE_IMAGE_WIDTHS,
    type OfflineAudioQuality,
    type OfflineImageMaxWidth,
  } from "#lib/settings/device-settings.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { platform } from "#platform/client";

  import SettingsSection from "./SettingsSection.svelte";

  const app = useApp();
  const feedback = usePageFeedback();
  const bytes = (value: number) => formatBytes(value, app.user?.locale);

  let clearDialog = $state<HTMLDialogElement>();
  let reloadingLibrary = $state(false);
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
  <div {...style("item-list")}>
    <div {...style("item-row")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--hard-drive")}></span>
      </span>
      <div {...style("item-row-content")}>
        <strong>
          {$t`This device`}
        </strong>
        <p {...style("tabular-nums item-row-description")}>
          {#if deviceFree === null}
            {const size = $derived(bytes(app.offline.bytes))}
            {$plural(app.offline.count, {
              one: `# track saved offline · ${size}`,
              other: `# tracks saved offline · ${size}`,
            })}
          {:else}
            {const size = $derived(bytes(app.offline.bytes))}
            {const free = $derived(bytes(deviceFree))}
            {$plural(app.offline.count, {
              one: `# track saved offline · ${size} · ${free} free`,
              other: `# tracks saved offline · ${size} · ${free} free`,
            })}
          {/if}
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
      {const { done, total } = $derived(app.offline.progress)}
      {const doneCount = $derived(app.formatCount(done))}
      <div {...style("item-row")}>
        <span {...style("item-row-icon")}>
          <span {...style("icon-lucide--download")}></span>
        </span>
        <div {...style("item-row-content")}>
          <strong>
            {$t`Saving offline`}
          </strong>
          <p {...style("tabular-nums item-row-description")}>
            {app.online
              ? $plural(total, {
                  one: `${doneCount} of # track saved`,
                  other: `${doneCount} of # tracks saved`,
                })
              : $plural(total, {
                  one: `${doneCount} of # track saved. The rest follow when you are online.`,
                  other: `${doneCount} of # tracks saved. The rest follow when you are online.`,
                })}
          </p>
        </div>
        <button
          {...style("button-icon")}
          type="button"
          aria-label={$t`Stop saving offline`}
          onclick={() => {
            void app.offline.cancel();
          }}
        >
          <span {...style("icon-lucide--circle-stop")}></span>
        </button>
      </div>
    {/if}
    <MediaFolderRow />
    <label {...style("settings-preference")}>
      <span {...style("settings-preference-copy")}>
        <strong>
          {$t`Offline audio quality`}
        </strong>
        <small {...style("settings-preference-description")}>
          {$t`Choose the sound quality saved on this device for offline listening.`}
        </small>
      </span>
      <select
        {...style("settings-preference-control")}
        value={app.offline.audioQuality}
        onchange={(event) => {
          app.offline.setAudioQuality(event.currentTarget.value as OfflineAudioQuality);
        }}
      >
        <option value="low">{$t`Standard (96 kbps)`}</option>
        <option value="high">{$t`High (192 kbps)`}</option>
      </select>
    </label>
    <label {...style("settings-preference")}>
      <span {...style("settings-preference-copy")}>
        <strong>
          {$t`Offline artwork size`}
        </strong>
        <small {...style("settings-preference-description")}>
          {$t`Maximum artwork width kept on this device. Smaller sizes use less storage.`}
        </small>
      </span>
      <select
        {...style("settings-preference-control")}
        value={String(app.offline.imageMaxWidth)}
        onchange={(event) => {
          app.offline.setImageMaxWidth(Number(event.currentTarget.value) as OfflineImageMaxWidth);
        }}
      >
        {#each OFFLINE_IMAGE_WIDTHS as width}
          <option value={String(width)}>{`${String(width)} px`}</option>
        {/each}
      </select>
    </label>
    {#if app.offline.outdatedCount > 0}
      <div {...style("item-row")}>
        <span {...style("item-row-icon")}>
          <span {...style("icon-lucide--download")}></span>
        </span>
        <div {...style("item-row-content")}>
          <strong>
            {$t`Redownload offline copies`}
          </strong>
          <p {...style("tabular-nums item-row-description")}>
            {$plural(app.offline.outdatedCount, {
              one: "# saved track uses different audio quality or artwork settings.",
              other: "# saved tracks use different audio quality or artwork settings.",
            })}
          </p>
        </div>
        <button
          {...style("button-icon")}
          type="button"
          aria-label={$t`Redownload offline copies`}
          disabled={!app.online || Boolean(app.offline.progress)}
          onclick={() => {
            void app.offline.redownload();
          }}
        >
          <span {...style("icon-lucide--download")}></span>
        </button>
      </div>
    {/if}
    <div {...style("item-row")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--refresh-cw")}></span>
      </span>
      <div {...style("item-row-content")}>
        <strong>
          {$t`Reload library`}
        </strong>
        <p {...style("item-row-description")}>
          {$t`Reads the library again from the server. Saved offline music stays on this device.`}
        </p>
      </div>
      <button
        {...style("button-icon")}
        type="button"
        aria-label={$t`Reload library`}
        disabled={!app.online || reloadingLibrary}
        onclick={async () => {
          reloadingLibrary = true;
          try {
            await feedback.run(() => app.reloadLibraryFromServer(), msg`Library reloaded`);
          } finally {
            reloadingLibrary = false;
          }
        }}
      >
        <span {...style("icon-lucide--refresh-cw")}></span>
      </button>
    </div>
    <div {...style("item-row")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--trash-2")}></span>
      </span>
      <div {...style("item-row-content")}>
        <strong>
          {$t`Remove all offline copies`}
        </strong>
        <p {...style("item-row-description")}>
          {$t`Frees ${bytes(app.offline.bytes)}. Your library stays on this device.`}
        </p>
      </div>
      <button
        {...style("text-danger button-icon")}
        type="button"
        aria-label={$t`Remove all offline copies`}
        disabled={app.offline.count === 0 && app.offline.bytes === 0}
        onclick={() => {
          clearDialog?.showModal();
        }}
      >
        <span {...style("icon-lucide--trash-2")}></span>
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

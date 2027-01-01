<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { collectionFilesPath } from "#lib/library/collection-ref.ts";
  import { useApp } from "#lib/state.svelte.ts";

  import { releaseUrl } from "./app-update.svelte.ts";

  const app = useApp();
  const update = app.update;

  let error = $state<UiMessage | null>(null);

  async function run(action: () => Promise<void>, failure: MessageDescriptor) {
    error = null;
    try {
      await action();
    } catch (cause) {
      console.error("The update failed", cause);
      error = errorMessage(cause, failure);
    }
  }
</script>

{#if update.supported}
  {const available = $derived(update.available)}
  <div {...style("item-row")}>
    <span {...style("item-row-icon")}>
      <span {...style("icon-lucide--circle-arrow-up")}></span>
    </span>
    <div {...style("item-row-content")}>
      <strong>
        {#if available}
          {$t`Streamist ${available.version} is available`}
        {:else}
          {$t`Updates`}
        {/if}
      </strong>
      <p {...style("tabular-nums item-row-description")} role="status">
        {#if update.progress !== null}
          {$t`Downloading: ${update.progress}%`}
        {:else if update.checking}
          {$t`Looking for updates…`}
        {:else if available}
          {#if app.serverVersion && app.serverBehindUpdate}
            {$t`Your server still runs ${app.serverVersion}. Update it first, or some things may not work.`}
          {:else if available.reopens}
            {$t`Streamist closes for the update and opens again.`}
          {:else if available.installs}
            {$t`Streamist will close to install the update; reopen it afterward. Android may ask for install permission or a Play Protect scan.`}
          {:else}
            {$t`Download the portable archive and replace your current installation.`}
          {/if}
        {:else if update.upToDate}
          {$t`This is the latest version.`}
        {:else}
          {$t`Streamist looks for new versions while it is open.`}
        {/if}
      </p>
      {#if available}
        <a
          {...style("inline-block mt-1 text-accent-text font-semibold actionable:ah:underline")}
          href={releaseUrl(available.version)}
          target="_blank"
          rel="noreferrer"
        >
          {available.installs ? $t`What's new` : $t`What's new and downloads`}
        </a>
      {/if}
      {#if error}
        <p {...style("mt-1 text-danger")} role="alert">
          {typeof error === "string" ? error : $t(error)}
        </p>
      {/if}
    </div>
    <div
      {...style(
        "item-row-actions",
        // Two buttons leave no room for the text on a narrow screen, so they go below it.
        available?.installs &&
          app.serverBehindUpdate &&
          "max-split:mt-1 max-split:pl-10.5 max-split:basis-full max-split:flex-row-reverse max-split:justify-end",
      )}
    >
      {#if !available || app.serverBehindUpdate}
        <button
          {...style("button-secondary button-fit")}
          type="button"
          disabled={update.checking || update.progress !== null}
          onclick={() => {
            void run(() => update.check(), msg`Could not check for updates. Try again later.`);
          }}
        >
          {available ? $t`Check again` : $t`Check for updates`}
        </button>
      {/if}
      {#if available?.installs}
        <button
          {...style("button-primary button-fit")}
          type="button"
          disabled={update.progress !== null}
          onclick={() => {
            void run(() => update.install(), msg`Could not install the update. Try again later.`);
          }}
        >
          {update.progress === null ? $t`Update now` : $t`Updating…`}
        </button>
      {/if}
    </div>
  </div>
{:else if app.pageOutdated}
  <div {...style("item-row")}>
    <span {...style("item-row-icon")}>
      <span {...style("icon-lucide--circle-arrow-up")}></span>
    </span>
    <div {...style("item-row-content")}>
      <strong>
        {$t`A new version of Streamist is available`}
      </strong>
      <p {...style("item-row-description")} role="status">
        {#if app.reloadBlocker === "offline"}
          {$t`The server was updated. Connect to the internet to load the new version.`}
        {:else if app.reloadBlocker === "uploading"}
          {$t`The server was updated. Reload the page once the uploads are finished.`}
        {:else if app.reloadBlocker === "unsent" && app.files.unsent}
          {$t`“${app.files.unsent.name}” could not be uploaded. Try again or remove it from the list before you reload the page.`}
        {:else if app.reloadBlocker === "editing"}
          {$t`The server was updated. Save or discard your changes before you reload the page.`}
        {:else if app.player.playsHere}
          {$t`The server was updated. Reloading the page opens the new version, but stops the music.`}
        {:else}
          {$t`The server was updated. Reload the page to use the new version.`}
        {/if}
      </p>
      {#if app.reloadBlocker === "unsent" && app.files.unsent}
        {const { type, id } = $derived(app.files.unsent.owner)}
        <a
          {...style("inline-block mt-1 text-accent-text font-semibold actionable:ah:underline")}
          href={app.client.href(collectionFilesPath({ kind: type, id }))}
        >
          {$t`Show the file`}
        </a>
      {/if}
    </div>
    <button
      {...style("button-primary button-fit")}
      type="button"
      disabled={app.reloadBlocker !== null}
      onclick={() => {
        location.reload();
      }}
    >
      {$t`Reload`}
    </button>
  </div>
{/if}

<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { formatBytes } from "#lib/format.ts";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { chooseMediaFolder, mediaFolder, resetMediaFolder } from "#platform/client";

  import type { MediaFolder } from "./media-folder.ts";

  const app = useApp();

  const bytes = (value: number) => formatBytes(value, app.user?.locale);

  let folder = $state<MediaFolder | null>(null);
  let changing = $state(false);
  let error = $state<UiMessage | null>(null);

  // A move goes on when the page is left, so it may have been started by an earlier one.
  const busy = $derived(changing || Boolean(folder?.moving));

  async function refresh() {
    folder = await mediaFolder();
  }

  onMount(() => {
    refresh().catch((cause: unknown) => {
      console.error("The offline folder is unavailable", cause);
    });
  });

  $effect(() => {
    if (!busy) {
      return;
    }
    const timer = setInterval(() => {
      void refresh();
    }, 500);
    return () => {
      clearInterval(timer);
    };
  });

  async function change(action: () => Promise<unknown>) {
    changing = true;
    error = null;
    try {
      await action();
    } catch (cause) {
      error = errorMessage(cause, msg`Could not move the saved music`);
    } finally {
      changing = false;
      await refresh();
    }
  }
</script>

{#if folder}
  <div {...style("item-row")}>
    <span {...style("item-row-icon")}>
      <span {...style("icon-lucide--folder")}></span>
    </span>
    <div {...style("item-row-content")}>
      <strong>
        {$t`Folder for saved music`}
      </strong>
      <p {...style("break-all select-text item-row-description")}>
        {folder.path}
      </p>
      {#if folder.moving}
        <p {...style("tabular-nums item-row-description")} role="status">
          {folder.moving.total
            ? $t`Moving: ${bytes(folder.moving.done)} of ${bytes(folder.moving.total)}`
            : $t`Moving…`}
        </p>
      {:else if !folder.available}
        <p {...style("mt-1 text-danger")}>
          {$t`This folder cannot be reached. Connect its drive, or choose another folder and save music offline again.`}
        </p>
      {/if}
      {#if error}
        <p {...style("mt-1 text-danger")} role="alert">
          {typeof error === "string" ? error : $t(error)}
        </p>
      {/if}
    </div>
    <div {...style("item-row-actions")}>
      {#if folder.chosen}
        <button
          {...style("button-icon")}
          type="button"
          aria-label={$t`Use the default folder`}
          disabled={busy}
          onclick={() => {
            void change(resetMediaFolder);
          }}
        >
          <span {...style("icon-lucide--rotate-ccw")}></span>
        </button>
      {/if}
      <button
        {...style("button-icon")}
        type="button"
        aria-label={$t`Choose another folder`}
        disabled={busy}
        onclick={() => {
          void change(() => chooseMediaFolder($t`Choose where to keep saved music`));
        }}
      >
        <span {...style("icon-lucide--folder-open")}></span>
      </button>
    </div>
  </div>
{/if}

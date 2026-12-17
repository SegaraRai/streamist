<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import { TRASH_RETENTION_DAYS, type TrashEntry } from "@streamist/core";
  import { msg, plural, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { formatBytes } from "#lib/offline/offline-space.ts";
  import { formatDay, type DateDisplay } from "#lib/settings/dates.ts";
  import { SettingsFeedback, setSettingsFeedback } from "#lib/settings/feedback.svelte.ts";
  import ListPlaceholder from "#lib/settings/ListPlaceholder.svelte";
  import SettingsFeedbackBanner from "#lib/settings/SettingsFeedbackBanner.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { platform } from "#platform/client";

  import { getTrash, purgeTrash, restoreTrash } from "./trash.ts";

  let { dates }: { dates: DateDisplay } = $props();

  const app = useApp();
  const client = app.client;
  // Restoring and purging say how they went at the top of the page, as settings do.
  const feedback = setSettingsFeedback(new SettingsFeedback());
  // A token cannot purge, and the app signs in with one: the website purges.
  const nativeClient = platform === "native";

  let entries = $state<TrashEntry[] | null>(null);
  let failed = $state(false);
  let purgeDialog = $state<HTMLDialogElement>();
  /** The entry to purge, or null for the whole trash. */
  let purging = $state<TrashEntry | null>(null);

  async function load() {
    try {
      entries = await getTrash(client);
      failed = false;
    } catch {
      failed = true;
    }
  }

  // A deletion here or on another device changes the trash: read it again once changes settle.
  $effect(() => {
    void app.library.snapshot;
    const timer = setTimeout(() => void load(), untrack(() => entries) === null ? 0 : 1000);
    return () => {
      clearTimeout(timer);
    };
  });

  function kindLabel(kind: TrashEntry["kind"]): string {
    switch (kind) {
      case "track":
        return $t`Track`;
      case "album":
        return $t`Album`;
      case "artist":
        return $t`Artist`;
      case "playlist":
        return $t`Playlist`;
      case "image":
        return $t`Image`;
      case "tag":
        return $t`Tag`;
    }
  }

  /**
   * What a deletion holds, as one message per kind. A playlist, artist or tag takes only small
   * images, if anything, so their size says nothing.
   */
  function details(entry: TrashEntry): string {
    const size = formatBytes(entry.byteSize, app.user?.locale);
    switch (entry.kind) {
      case "track":
        return $t`Track · ${size}`;
      case "album":
        return $plural(entry.trackCount, {
          one: `Album · # track · ${size}`,
          other: `Album · # tracks · ${size}`,
        });
      case "image":
        return $t`Image · ${size}`;
      default:
        return kindLabel(entry.kind);
    }
  }

  async function restore(entry: TrashEntry) {
    feedback.clear();
    try {
      const result = await restoreTrash(client, entry.id);
      if (result.restored) {
        feedback.succeed(msg`Restored “${entry.name}”`);
      } else {
        const first = entries?.find(({ id }) => result.requires.includes(id));
        feedback.fail(
          first
            ? msg`Restore “${first.name}” first: “${entry.name}” belonged to it.`
            : msg`What “${entry.name}” belonged to was deleted for good, so it cannot be restored.`,
        );
      }
    } catch {
      feedback.fail();
    }
    await load();
  }

  async function purge() {
    const entry = purging;
    const done: MessageDescriptor = entry
      ? msg`Deleted “${entry.name}” for good`
      : msg`Emptied the trash`;
    await feedback.run(async () => {
      await purgeTrash(client, entry?.id);
      await load();
    }, done);
  }
</script>

<PageIntro
  title={$t`Trash`}
  description={$t`What you delete stays here for ${TRASH_RETENTION_DAYS} days, and then it is deleted for good.`}
>
  {#snippet actions()}
    {#if nativeClient}
      <p {...style("max-w-xs text-sm text-muted")}>
        {$t`Empty the trash from the Streamist website in your system browser.`}
      </p>
    {:else if entries && entries.length > 0}
      <button
        {...style("flex-none button-danger button-fit max-sm:self-start")}
        type="button"
        onclick={() => {
          purging = null;
          purgeDialog?.showModal();
        }}
      >
        <span {...style("icon-lucide--trash-2 flex-none")}></span>
        {$t`Empty trash`}
      </button>
    {/if}
  {/snippet}
</PageIntro>
<SettingsFeedbackBanner />
<section {...style("settings-section")}>
  <div {...style("settings-list")}>
    {#if entries}
      {#each entries as entry (entry.id)}
        <div {...style("settings-row")}>
          <span {...style("settings-icon")}>
            <span
              {...style(
                {
                  track: "icon-lucide--disc-3",
                  album: "icon-lucide--album",
                  artist: "icon-lucide--user-round",
                  playlist: "icon-lucide--list-music",
                  image: "icon-lucide--image",
                  tag: "icon-lucide--tag",
                }[entry.kind],
              )}
            ></span>
          </span>
          <div {...style("settings-row-content")}>
            <strong>
              {entry.name || kindLabel(entry.kind)}
            </strong>
            <p {...style("settings-row-description")}>
              {details(entry)}
            </p>
          </div>
          <div {...style("settings-row-aside")}>
            {$t`Deleted for good on ${formatDay(entry.purgeAt, dates)}`}
          </div>
          <div {...style("settings-row-actions")}>
            <button
              {...style("button-secondary")}
              type="button"
              onclick={() => void restore(entry)}
            >
              {$t`Restore`}
            </button>
            {#if !nativeClient}
              <button
                {...style("button-danger button-fit")}
                type="button"
                onclick={() => {
                  purging = entry;
                  purgeDialog?.showModal();
                }}
              >
                {$t`Delete now`}
              </button>
            {/if}
          </div>
        </div>
      {:else}
        <p {...style("settings-empty")}>
          {$t`The trash is empty.`}
        </p>
      {/each}
    {:else}
      <ListPlaceholder {failed} />
    {/if}
  </div>
</section>

<ConfirmDialog
  bind:element={purgeDialog}
  labelledby="purge-trash-title"
  title={purging ? $t`Delete for good?` : $t`Empty the trash?`}
  confirmLabel={purging ? $t`Delete now` : $t`Empty trash`}
  danger
  onconfirm={purge}
>
  {#snippet message()}
    {#if purging}
      <Trans>
        “<strong>{purging.name}</strong>” and its files will be deleted now. This cannot be undone.
      </Trans>
    {:else}
      {$t`Everything in the trash and its files will be deleted now. This cannot be undone.`}
    {/if}
  {/snippet}
</ConfirmDialog>

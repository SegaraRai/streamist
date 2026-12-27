<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import { TRASH_RETENTION_DAYS, type TrashEntry } from "@streamist/core/maintenance";
  import { Trans, msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { formatBytes } from "#lib/format.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import BrowserLink from "#lib/ui/BrowserLink.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { PageFeedback, setPageFeedback } from "#lib/ui/feedback.svelte.ts";
  import FeedbackBanner from "#lib/ui/FeedbackBanner.svelte";
  import ListPlaceholder from "#lib/ui/ListPlaceholder.svelte";
  import { platform } from "#platform/client";

  import { getTrashOverview } from "./trash.remote.ts";
  import { downloadTrashOriginals, getTrash, purgeTrash, restoreTrash } from "./trash.ts";

  const DAY = 24 * 60 * 60_000;
  /** A deletion this close to its purge is shown as urgent. */
  const URGENT_DAYS = 3;

  type Order = "newest" | "purgeSoonest" | "largest" | "name";

  let {
    dates,
  }: {
    dates: DateDisplay;
  } = $props();

  const app = useApp();
  const client = app.client;
  // A token cannot purge, and the app signs in with one: the website purges.
  const nativeClient = platform === "native";

  // Restoring and purging say how they went at the top of the page, as settings do. Context must
  // be set before the component awaits anything.
  const feedback = setPageFeedback(new PageFeedback());

  // The first render lists what the server read with the page.
  const overview = $derived(await getTrashOverview());
  const now = untrack(() => overview?.readAt ?? Date.now());

  let entries = $state<TrashEntry[] | null>(untrack(() => overview?.entries ?? null));
  let failed = $state(false);
  let purgeDialog = $state<HTMLDialogElement>();
  /** The entry to purge, or null for the whole trash. */
  let purging = $state<TrashEntry | null>(null);

  let order = $state<Order>("newest");
  const sorted = $derived(
    entries &&
      entries.toSorted((left, right) => {
        switch (order) {
          case "purgeSoonest":
            return left.purgeAt.localeCompare(right.purgeAt);
          case "largest":
            return right.byteSize - left.byteSize;
          case "name":
            return left.name.localeCompare(right.name, app.user?.locale);
          default:
            return right.deletedAt.localeCompare(left.deletedAt);
        }
      }),
  );

  async function load() {
    try {
      entries = await getTrash(client);
      failed = false;
    } catch {
      failed = true;
    }
  }

  // A deletion here or on another device changes the trash: read it again once changes settle.
  let readWith = untrack(() => (overview ? app.library.contents : null));
  $effect(() => {
    if (app.library.contents === readWith) {
      return;
    }
    readWith = null;
    const timer = setTimeout(() => void load(), untrack(() => entries) === null ? 0 : 1000);
    return () => {
      clearTimeout(timer);
    };
  });

  /** Whole days left before the purge, counting a part of a day as a day. */
  function daysLeft(entry: TrashEntry): number {
    return Math.max(0, Math.ceil((Date.parse(entry.purgeAt) - now) / DAY));
  }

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
      case "attachment":
        return $t`Attachment`;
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
      case "attachment":
        return $t`Attachment · ${size}`;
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

  async function download(entry: TrashEntry) {
    feedback.clear();
    try {
      await downloadTrashOriginals(client, entry.id);
    } catch {
      feedback.fail(msg`“${entry.name}” has no originals to download.`);
    }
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
    {#if !entries?.length}
      <!-- Nothing to empty. -->
    {:else if nativeClient}
      <BrowserLink path="/trash">
        {$t`Empty in browser`}
      </BrowserLink>
    {:else}
      <button
        {...style("flex-none button-danger button-fit max-split:self-start")}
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
<FeedbackBanner />
{#if entries && entries.length > 1}
  <div {...style("flex mb-3 justify-end select-text")}>
    <label {...style("flex items-center gap-2 text-sm text-muted whitespace-nowrap")}>
      {$t`Sort by`}
      <select {...style("form-control")} bind:value={order}>
        <option value="newest">{$t`Deleted most recently`}</option>
        <option value="purgeSoonest">{$t`Deleted for good soonest`}</option>
        <option value="largest">{$t`Largest`}</option>
        <option value="name">{$t`By name`}</option>
      </select>
    </label>
  </div>
{/if}
<section {...style("mb-10 select-text")}>
  <div {...style("item-list")}>
    {#if entries}
      {#each sorted ?? [] as entry (entry.id)}
        {const days = $derived(daysLeft(entry))}
        <div {...style("item-row")}>
          <span {...style("item-row-icon")}>
            <span
              {...style(
                {
                  track: "icon-lucide--disc-3",
                  album: "icon-lucide--album",
                  artist: "icon-lucide--user-round",
                  playlist: "icon-lucide--list-music",
                  image: "icon-lucide--image",
                  attachment: "icon-lucide--paperclip",
                  tag: "icon-lucide--tag",
                }[entry.kind],
              )}
            ></span>
          </span>
          <div {...style("item-row-body")}>
            <div {...style("item-row-content")}>
              <strong>
                {entry.name || kindLabel(entry.kind)}
              </strong>
              <p {...style("item-row-description")}>
                {details(entry)}
              </p>
            </div>
            <div {...style("item-row-aside")}>
              <span
                {...style(days <= URGENT_DAYS && "text-danger font-semibold")}
                data-tooltip={$t`Deletes for good on ${formatMoment(entry.purgeAt, dates)}`}
              >
                {days === 0
                  ? $t`Deletes for good today`
                  : $plural(days, { one: "# day left", other: "# days left" })}
              </span>
            </div>
          </div>
          <div {...style("item-row-actions")}>
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Restore ${entry.name}`}
              onclick={() => {
                void restore(entry);
              }}
            >
              <span {...style("icon-lucide--undo-2")}></span>
            </button>
            {#if entry.kind === "track" || entry.kind === "album" || entry.kind === "image"}
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Download the originals of ${entry.name}`}
                onclick={() => {
                  void download(entry);
                }}
              >
                <span {...style("icon-lucide--download")}></span>
              </button>
            {:else}
              <!-- Keeps the other actions in line with the rows that have a download. -->
              <span {...style("button-icon-shape")} aria-hidden="true"></span>
            {/if}
            {#if !nativeClient}
              <button
                {...style("button-icon-danger")}
                type="button"
                aria-label={$t`Delete ${entry.name} now`}
                onclick={() => {
                  purging = entry;
                  purgeDialog?.showModal();
                }}
              >
                <span {...style("icon-lucide--trash-2")}></span>
              </button>
            {/if}
          </div>
        </div>
      {:else}
        <p {...style("item-list-empty")}>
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

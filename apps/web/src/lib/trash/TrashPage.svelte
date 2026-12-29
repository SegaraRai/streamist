<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import { TRASH_RETENTION_DAYS, type TrashEntry } from "@streamist/core/maintenance";
  import { Trans, msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { formatBytes } from "#lib/format.ts";
  import ListLoading from "#lib/loading/ListLoading.svelte";
  import { shown } from "#lib/loading/load.ts";
  import { Loaded } from "#lib/loading/loaded.svelte.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import BrowserLink from "#lib/ui/BrowserLink.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { PageFeedback, setPageFeedback } from "#lib/ui/feedback.svelte.ts";
  import FeedbackBanner from "#lib/ui/FeedbackBanner.svelte";
  import { platform } from "#platform/client";

  import { getTrashOverview } from "./trash.remote.ts";
  import { downloadTrashOriginals, getTrash, purgeTrash, restoreTrash } from "./trash.ts";

  const DAY = 24 * 60 * 60_000;

  /** Threshold in days before permanent purge at which the countdown is highlighted as urgent. */
  const URGENT_DAYS = 3;

  type Order = "newest" | "purgeSoonest" | "largest" | "name";

  let {
    dates,
  }: {
    dates: DateDisplay;
  } = $props();

  const app = useApp();
  const client = app.client;
  // OAuth tokens cannot purge trash, so native apps link to the web UI for permanent deletion.
  const nativeClient = platform === "native";

  // Register page feedback context before any `await` in the component script.
  const feedback = setPageFeedback(new PageFeedback());

  // Initial SSR render uses the trash list fetched by the remote query.
  const overview = $derived(await getTrashOverview());
  const now = untrack(() => overview?.readAt ?? Date.now());

  const trash = new Loaded<TrashEntry[]>(untrack(() => overview?.entries ?? null));
  const entries = $derived(shown(trash.state));
  let purgeDialog = $state<HTMLDialogElement>();
  /** Trash entry targeted for permanent deletion, or null when emptying the entire trash. */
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

  function load() {
    return trash.load(() => getTrash(client));
  }

  // Refresh trash after debounced library changes (e.g. deletions on this or another device).
  let readWith = untrack(() => (overview ? app.library.version : null));
  $effect(() => {
    if (app.library.version === readWith) {
      return;
    }
    readWith = null;
    const timer = setTimeout(() => void load(), untrack(() => entries) === null ? 0 : 1000);
    return () => {
      clearTimeout(timer);
    };
  });

  /** Remaining days until permanent purge, rounded up to whole days. */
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
   * Formats the summary subtitle for a trash entry. Omits byte sizes for playlists, artists, and
   * tags since they store at most small image metadata.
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
            : msg`The parent item for “${entry.name}” was permanently deleted, so it cannot be restored.`,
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
  description={$t`Deleted items stay here for ${TRASH_RETENTION_DAYS} days before being permanently deleted.`}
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
      <ListLoading of={trash} />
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
              <!-- Spacer aligning action buttons with rows that include a download button. -->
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
      <ListLoading of={trash} />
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

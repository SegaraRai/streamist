<script lang="ts">
  import type { TagView } from "@streamist/client";
  import { tagNameKey } from "@streamist/core/library";
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { TAG_NAME_MAX_LENGTH } from "@streamist/core/text";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { shownOf } from "#lib/library/library-contents.ts";
  import { useTags } from "#lib/library/watch-library.svelte.ts";
  import RenameForm from "#lib/settings/RenameForm.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";
  import ListPlaceholder from "#lib/ui/ListPlaceholder.svelte";

  import { searchPath, tagQuery } from "./tag-search.ts";

  const app = useApp();
  const client = app.client;
  const tags = useTags(app.library);

  const usage = $derived(tags.usage);
  let editingId = $state<string | null>(null);
  let error = $state<UiMessage | null>(null);
  let deleteDialog = $state<HTMLDialogElement>();
  let pendingDelete = $state<TagView | null>(null);

  function beginRename(tag: TagView) {
    editingId = tag.id;
    error = null;
  }

  async function rename(tag: TagView, name: string) {
    if (
      tags.all.some((other) => other.id !== tag.id && tagNameKey(other.name) === tagNameKey(name))
    ) {
      error = msg`A tag with this name already exists`;
      return;
    }
    try {
      await app.library.renameTag(tag.id, name);
      editingId = null;
    } catch (cause) {
      error = errorMessage(cause, msg`Could not rename the tag`);
    }
  }

  function openDelete(tag: TagView) {
    pendingDelete = tag;
    deleteDialog?.showModal();
  }
</script>

{#if shownOf(tags.contents, "settings") === "pending"}
  <div {...style("item-list")}>
    <ListPlaceholder failed={tags.failed || app.library.status === "error"} onretry={tags.retry} />
  </div>
{:else if tags.all.length === 0}
  <div {...style("item-list")}>
    <p {...style("item-list-empty")}>
      {$t`No tags yet. Add them from the edit dialog of an album or track.`}
    </p>
  </div>
{:else}
  <div {...style("item-list")}>
    {#each tags.all as tag (tag.id)}
      {const count = $derived(usage.get(tag.id) ?? { albums: 0, tracks: 0 })}
      <div {...style("item-row")}>
        <span {...style("item-row-icon")}>
          <span {...style("icon-lucide--tag")}></span>
        </span>
        {#if editingId === tag.id}
          <RenameForm
            value={tag.name}
            label={$t`Tag name`}
            maxlength={TAG_NAME_MAX_LENGTH}
            onsave={(name) => rename(tag, name)}
            oncancel={() => {
              editingId = null;
            }}
          />
        {:else}
          {const usageText = $derived.by(() => {
            const parts: string[] = [];
            if (count.albums) {
              parts.push($plural(count.albums, { one: "# album", other: "# albums" }));
            }
            if (count.tracks) {
              parts.push($plural(count.tracks, { one: "# track", other: "# tracks" }));
            }
            return parts.length > 0 ? parts.join(" · ") : $t`Not used`;
          })}
          <div {...style("item-row-body")}>
            <div {...style("item-row-content")}>
              <a {...style("font-bold")} href={client.href(searchPath(tagQuery(tag.name)))}>
                {tag.name}
              </a>
            </div>
            <div {...style("item-row-aside")}>
              <span>{usageText}</span>
            </div>
          </div>
          <div {...style("item-row-actions")}>
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Rename ${tag.name}`}
              onclick={() => {
                beginRename(tag);
              }}
            >
              <span {...style("icon-lucide--pencil")}></span>
            </button>
            <button
              {...style("button-icon-danger")}
              type="button"
              aria-label={$t`Delete ${tag.name}`}
              onclick={() => {
                openDelete(tag);
              }}
            >
              <span {...style("icon-lucide--trash-2")}></span>
            </button>
          </div>
        {/if}
      </div>
    {/each}
  </div>
  {#if error}
    <p {...style("text-danger")} role="alert">
      {typeof error === "string" ? error : $t(error)}
    </p>
  {/if}
{/if}

<DestructiveConfirmDialog
  bind:element={deleteDialog}
  labelledby="tag-delete-title"
  title={$t`Delete tag?`}
  onconfirm={async () => {
    if (pendingDelete) {
      await app.library.deleteTag(pendingDelete.id);
    }
  }}
>
  {#snippet children()}
    <p {...style("text-muted leading-relaxed")}>
      {$t`The tag will be removed from every album and track, and its profile rules stop applying. It is moved to the trash, where you can restore it for ${TRASH_RETENTION_DAYS} days.`}
    </p>
    {#if pendingDelete}
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Tag`}
        </span>
        <strong>
          {pendingDelete.name}
        </strong>
      </section>
    {/if}
  {/snippet}
</DestructiveConfirmDialog>

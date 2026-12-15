<script lang="ts">
  import { TAG_NAME_MAX_LENGTH, tagNameKey } from "@streamist/core";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import type { TagView } from "#lib/types.ts";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";

  import { searchPath, tagQuery } from "./tag-search.ts";

  const app = useApp();
  const client = app.client;

  const usage = $derived(app.library.tagUsage());
  let editingId = $state<string | null>(null);
  let draft = $state("");
  let error = $state<UiMessage | null>(null);
  let deleteDialog = $state<HTMLDialogElement>();
  let pendingDelete = $state<TagView | null>(null);

  function beginRename(tag: TagView) {
    editingId = tag.id;
    draft = tag.name;
    error = null;
  }

  async function rename(tag: TagView) {
    const name = draft.trim();
    if (!name || name === tag.name) {
      editingId = null;
      return;
    }
    if (
      app.library.tags.some(
        (other) => other.id !== tag.id && tagNameKey(other.name) === tagNameKey(name),
      )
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

{#if app.library.tags.length === 0}
  <div {...style("settings-list")}>
    <p {...style("settings-empty")}>
      {$t`No tags yet. Add them from the edit dialog of an album or track.`}
    </p>
  </div>
{:else}
  <div {...style("settings-list")}>
    {#each app.library.tags as tag (tag.id)}
      {@const count = usage.get(tag.id) ?? { albums: 0, tracks: 0 }}
      <div {...style("settings-row")}>
        <span {...style("settings-icon")}>
          <span {...style("icon-lucide--tag")}></span>
        </span>
        {#if editingId === tag.id}
          <form
            {...style("flex min-w-0 flex-1 gap-2")}
            onsubmit={(event) => {
              event.preventDefault();
              void rename(tag);
            }}
          >
            <input
              {...style("min-w-0 flex-1 form-control")}
              aria-label={$t`Tag name`}
              maxlength={TAG_NAME_MAX_LENGTH}
              required
              bind:value={draft}
            />
            <button {...style("button-primary button-fit")} type="submit">
              {$t`Save`}
            </button>
            <button
              {...style("button-secondary button-fit")}
              type="button"
              onclick={() => {
                editingId = null;
              }}
            >
              {$t`Cancel`}
            </button>
          </form>
        {:else}
          <div {...style("settings-row-content")}>
            <a {...style("font-bold")} href={client.href(searchPath(tagQuery(tag.name)))}>
              {tag.name}
            </a>
          </div>
          <div {...style("settings-row-aside")}>
            {#if count.albums}
              <span>{$plural(count.albums, { one: "# album", other: "# albums" })}</span>
            {/if}
            {#if count.tracks}
              <span>{$plural(count.tracks, { one: "# track", other: "# tracks" })}</span>
            {/if}
            {#if !count.albums && !count.tracks}
              <span>{$t`Not used`}</span>
            {/if}
          </div>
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
            {...style("text-danger button-icon")}
            type="button"
            aria-label={$t`Delete ${tag.name}`}
            onclick={() => {
              openDelete(tag);
            }}
          >
            <span {...style("icon-lucide--trash-2")}></span>
          </button>
        {/if}
      </div>
    {/each}
  </div>
  {#if error}
    <p {...style("text-danger")}>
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
      {$t`The tag will be removed from every album and track. Profile rules for it stop applying.`}
    </p>
    {#if pendingDelete}
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Tag`}
        </span>
        <strong>
          {pendingDelete.name}
        </strong>
      </section>
    {/if}
  {/snippet}
</DestructiveConfirmDialog>

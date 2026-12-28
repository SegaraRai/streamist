<script lang="ts">
  import { goto } from "$app/navigation";
  import type { Collection } from "@streamist/client";
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import { collectionPath } from "#lib/library/collection-ref.ts";
  import { collectionSubject } from "#lib/library/menu-subject.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import ActionSubmenu from "#lib/ui/ActionSubmenu.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";
  import { platform } from "#platform/client";

  import AddToPlaylistDialog from "./AddToPlaylistDialog.svelte";
  import CollectionPlaybackItems from "./CollectionPlaybackItems.svelte";
  import { deleteAndLeave } from "./delete-and-leave.ts";
  import LinkMenuItems from "./LinkMenuItems.svelte";

  const app = useApp();
  const client = app.client;

  let {
    collection,
    context,
    contextMenu = false,
  }: {
    collection: Collection;
    /** Optional prefix to disambiguate menu IDs when the same playlist appears multiple times on one page. */
    context?: string;
    /** When true, omits the trigger button and opens only as a context menu at the pointer. */
    contextMenu?: boolean;
  } = $props();

  const instanceId = $derived([context, collection.id].filter(Boolean).join("-"));

  let editDialog = $state<HTMLDialogElement>();
  let deleteDialog = $state<HTMLDialogElement>();
  let title = $state("");
  let addingToPlaylist = $state(false);

  function openEdit() {
    title = collection.title;
    editDialog?.showModal();
  }

  async function save() {
    await app.library.renamePlaylist(collection.id, title);
    editDialog?.close();
  }

  async function exportFiles(quality: "original" | "encoded") {
    try {
      await app.library.exportArchive([collection.id], quality);
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not export the files`);
    }
  }

  async function remove() {
    await deleteAndLeave(app, collection.id, "/playlists", (id) => app.library.deletePlaylist(id));
  }
</script>

{#snippet ellipsis()}
  <span {...style("icon-lucide--ellipsis flex-none text-xl")}></span>
{/snippet}

<ActionMenu
  id={`playlist-actions-${instanceId}`}
  label={$t`Playlist actions`}
  bordered
  trigger={contextMenu ? undefined : ellipsis}
  subject={collectionSubject(collection)}
>
  <CollectionPlaybackItems
    {collection}
    menuId={`playlist-actions-${instanceId}`}
    onotherplaylists={() => {
      addingToPlaylist = true;
    }}
  />
  <div {...style("action-menu-divider")} role="separator"></div>
  {#if contextMenu && platform !== "native"}
    <LinkMenuItems href={client.href(collectionPath(collection))} />
  {/if}
  <ActionSubmenu
    id={`playlist-export-${instanceId}`}
    label={$t`Export files`}
    shortcut="x"
    icon={style("icon-lucide--hard-drive-download")}
    disabled={!collection.trackIds.length}
  >
    <button
      {...style("action-menu-item")}
      type="button"
      onclick={() => {
        void exportFiles("original");
      }}
    >
      <span {...style("icon-lucide--file")}></span>
      {$t`Original`}
    </button>
    <button
      {...style("action-menu-item")}
      type="button"
      onclick={() => {
        void exportFiles("encoded");
      }}
    >
      <span {...style("icon-lucide--file-down")}></span>
      {$t`Encoded`}
    </button>
  </ActionSubmenu>
  {#if app.canManageLibrary}
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("action-menu-item")}
      type="button"
      aria-keyshortcuts="e"
      onclick={() => {
        openEdit();
      }}
    >
      <span {...style("icon-lucide--pencil")}></span>
      {$t`Edit`}
    </button>
    <button
      {...style("action-menu-item")}
      type="button"
      aria-keyshortcuts="i"
      onclick={() => {
        void goto(client.href(collectionPath(collection, "/images")));
      }}
    >
      <span {...style("icon-lucide--images")}></span>
      {$t`Manage images`}
    </button>
    <button
      {...style("action-menu-item")}
      type="button"
      aria-keyshortcuts="v"
      onclick={() => {
        void goto(client.href("/profiles"));
      }}
    >
      <span {...style("icon-lucide--users-round")}></span>
      {$t`Profile visibility`}
    </button>
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("text-danger action-menu-item")}
      type="button"
      aria-keyshortcuts="d"
      onclick={() => {
        deleteDialog?.showModal();
      }}
    >
      <span {...style("icon-lucide--trash-2")}></span>
      {$t`Delete`}
    </button>
  {/if}
</ActionMenu>

<AddToPlaylistDialog
  bind:open={addingToPlaylist}
  id={`playlist-actions-add-${instanceId}`}
  trackIds={collection.trackIds}
  excludePlaylistId={collection.kind === "playlist" ? collection.id : undefined}
/>

<ModalDialog
  bind:element={editDialog}
  labelledby={`edit-playlist-title-${instanceId}`}
  dismissible={false}
>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <ModalHeader id={`edit-playlist-title-${instanceId}`}>
      {$t`Edit playlist`}
    </ModalHeader>
    <label {...style("form-field")}>
      {$t`Title`}
      <input {...style("form-control")} required maxlength={TEXT_MAX_LENGTH} bind:value={title} />
    </label>
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        onclick={() => {
          editDialog?.close();
        }}
      >
        {$t`Cancel`}
      </button>
      <button {...style("button-primary")} type="submit">
        {$t`Save`}
      </button>
    </div>
  </form>
</ModalDialog>

<ConfirmDialog
  bind:element={deleteDialog}
  labelledby={`delete-playlist-title-${instanceId}`}
  title={$t`Delete playlist?`}
  confirmLabel={$t`Delete`}
  danger
  onconfirm={remove}
>
  {#snippet message()}
    <Trans>
      “<strong>{collection.title}</strong>” will be moved to the trash, where you can restore it for {TRASH_RETENTION_DAYS}
      days.
    </Trans>
  {/snippet}
</ConfirmDialog>

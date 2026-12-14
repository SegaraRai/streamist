<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { plural, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { localizedTrackSubtitle } from "#lib/library/collection-subtitle.ts";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import { collectionDetailPageData } from "#lib/library/page-loads.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";

  const app = useApp();
  const client = app.client;

  const data = $derived(collectionDetailPageData(await getAppData(), page.params.id ?? ""));
  const collection = $derived(data.detail?.collection);
  const tracks = $derived(data.detail?.tracks ?? []);
  const entryIds = $derived(data.detail?.entryIds ?? []);

  let editDialog = $state<HTMLDialogElement>();
  let deleteDialog = $state<HTMLDialogElement>();
  let title = $state("");

  function openEdit() {
    title = collection?.title ?? "";
    editDialog?.showModal();
  }

  async function save() {
    if (!collection) {
      return;
    }
    await app.library.renamePlaylist(collection.id, title);
    await getAppData().refresh();
    editDialog?.close();
  }

  async function remove() {
    if (!collection) {
      return;
    }
    await app.library.deletePlaylist(collection.id);
    await goto(client.href("/playlists"), { invalidateAll: true });
  }
</script>

<svelte:head><title>{collection?.title ?? $t`Playlist`} · Streamist</title></svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero
      {collection}
      eyebrow={$t`Playlist`}
      subtitle={localizedTrackSubtitle(
        collection.subtitle,
        $plural(collection.trackIds.length, { one: "# track", other: "# tracks" }),
      )}
    >
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          onclick={() => {
            if (tracks[0]) {
              app.player.play(tracks[0], tracks);
            }
          }}
        >
          <span {...style("icon-play-solid")}></span>
          {$t`Play`}
        </button>
        <button {...style("button-secondary")} type="button" onclick={openEdit}>
          <span {...style("icon-lucide--pencil")}></span>
          {$t`Edit`}
        </button>
        <a {...style("button-secondary")} href={client.href(`/playlists/${collection.id}/images`)}>
          <span {...style("icon-lucide--images")}></span>
          {$t`Manage images`}
        </a>
        <button
          {...style("button-danger button-fit")}
          type="button"
          onclick={() => {
            deleteDialog?.showModal();
          }}
        >
          <span {...style("icon-lucide--trash-2")}></span>
          {$t`Delete`}
        </button>
      {/snippet}
    </CollectionHero>
    <TrackList {tracks} {entryIds} playlistId={collection.id} />
  </div>
{:else}
  <div {...style("page-container empty-state")}>
    <h1 {...style("not-found-title")}>
      {$t`Playlist not found`}
    </h1>
    <a href={client.href("/playlists")}>
      {$t`Return to playlists`}
    </a>
  </div>
{/if}

<ModalDialog bind:element={editDialog} labelledby="edit-playlist-title">
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <h2 id="edit-playlist-title">
      {$t`Edit playlist`}
    </h2>
    <label {...style("form-field")}>
      {$t`Title`}
      <input {...style("form-control")} required maxlength="512" bind:value={title} />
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

{#if collection}
  <ConfirmDialog
    bind:element={deleteDialog}
    labelledby="delete-playlist-title"
    title={$t`Delete playlist?`}
    confirmLabel={$t`Delete`}
    danger
    onconfirm={remove}
  >
    {#snippet message()}
      <Trans>
        Delete “<strong>{collection.title}</strong>”?
      </Trans>
    {/snippet}
  </ConfirmDialog>
{/if}

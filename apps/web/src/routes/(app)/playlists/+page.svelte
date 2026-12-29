<script lang="ts">
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import { pageOrder } from "#lib/library/list-order.ts";
  import ListOrderSelect from "#lib/library/ListOrderSelect.svelte";
  import { useCollectionList } from "#lib/library/use-library.svelte.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  const app = useApp();
  const data = useCollectionList(app.library, "playlist", () =>
    pageOrder("playlist", app.device.values),
  );

  const orders = $derived([
    { value: "title", label: $t`Title (ascending)` },
    { value: "-title", label: $t`Title (descending)` },
    { value: "recent", label: $t`Recently updated` },
  ] as const);

  let dialog = $state<HTMLDialogElement>();
  let title = $state("");

  async function create() {
    const id = await app.library.createPlaylist(title);
    if (id) {
      title = "";
      dialog?.close();
    }
  }
</script>

<svelte:head>
  <title>{$t`Playlists`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro title={$t`Playlists`} description={$t`Small collections for particular moments.`}>
    {#snippet actions()}
      <ListOrderSelect
        value={app.device.values.playlistOrder}
        options={orders}
        onselect={(order) => {
          app.device.set("playlistOrder", order);
        }}
      />
      {#if app.canEditLibrary}
        <button
          {...style("button-secondary")}
          type="button"
          onclick={() => {
            dialog?.showModal();
          }}
        >
          <span {...style("icon-lucide--plus")}></span>
          {$t`New playlist`}
        </button>
      {/if}
    {/snippet}
  </PageIntro>
  <LoadState of={data}>
    {#snippet loading()}
      <CollectionGrid collections={data.placeholders} kind="playlist" />
    {/snippet}
    {#snippet children(items)}
      {#if items.length}
        <CollectionGrid collections={items} kind="playlist" ondraw={data.draw} />
      {:else}
        <section {...style("empty-state")}>
          <h2>
            {$t`No playlists yet.`}
          </h2>
          {#if app.canEditLibrary}
            <p>
              {$t`Gather tracks for a moment, a mood, or a trip.`}
            </p>
            <button
              {...style("button-primary")}
              type="button"
              onclick={() => {
                dialog?.showModal();
              }}
            >
              {$t`New playlist`}
            </button>
          {/if}
        </section>
      {/if}
    {/snippet}
  </LoadState>
</div>

<ModalDialog bind:element={dialog} labelledby="new-playlist-title" dismissible={false}>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void create();
    }}
  >
    <ModalHeader id="new-playlist-title">
      {$t`New playlist`}
    </ModalHeader>
    <label {...style("form-field")}>
      {$t`Title`}
      <input {...style("form-control")} required maxlength={TEXT_MAX_LENGTH} bind:value={title} />
    </label>
    <div {...style("modal-actions")}>
      <button {...style("button-secondary")} type="button" onclick={() => dialog?.close()}>
        {$t`Cancel`}
      </button>
      <button {...style("button-primary")} type="submit">
        {$t`Create`}
      </button>
    </div>
  </form>
</ModalDialog>

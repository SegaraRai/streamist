<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import { collectionListPageData } from "#lib/library/page-loads.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";

  const app = useApp();

  const data = $derived(collectionListPageData(await getAppData(), "playlist"));
  const playlists = $derived(data.collections);

  let dialog = $state<HTMLDialogElement>();
  let title = $state("");

  async function create() {
    const id = await app.library.createPlaylist(title);
    if (id) {
      await getAppData().refresh();
      title = "";
      dialog?.close();
    }
  }
</script>

<svelte:head><title>{$t`Playlists`} · Streamist</title></svelte:head>

<div {...style("page-container")}>
  <PageIntro
    title={$t`Playlists`}
    eyebrow={$t`Made by you`}
    description={$t`Small collections for particular moments.`}
  >
    {#snippet actions()}
      <button {...style("button-secondary")} type="button" onclick={() => dialog?.showModal()}>
        <span {...style("icon-lucide--plus")}></span>
        {$t`New playlist`}
      </button>
    {/snippet}
  </PageIntro>
  <CollectionGrid collections={playlists} />
</div>

<ModalDialog bind:element={dialog} labelledby="new-playlist-title">
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void create();
    }}
  >
    <h2 id="new-playlist-title">{$t`New playlist`}</h2>
    <label {...style("form-field")}>
      {$t`Title`}
      <input {...style("form-control")} required maxlength="512" bind:value={title} />
    </label>
    <div {...style("modal-actions")}>
      <button {...style("button-secondary")} type="button" onclick={() => dialog?.close()}
        >{$t`Cancel`}</button
      >
      <button {...style("button-primary")} type="submit">{$t`Create`}</button>
    </div>
  </form>
</ModalDialog>

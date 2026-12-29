<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import LoadFailed from "#lib/library/LoadFailed.svelte";
  import { useCollectionList } from "#lib/library/page-list.svelte.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const data = useCollectionList(app.library, "artist");

  const artists = $derived(data.items);
</script>

<svelte:head><title>{$t`Artists`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro title={$t`Artists`} description={$t`The voices and makers behind your collection.`} />
  {#if artists.length}
    <CollectionGrid collections={artists} kind="artist" ondraw={data.draw} />
  {:else if data.failed}
    <LoadFailed onretry={data.retry} />
  {:else}
    <EmptyLibrary />
  {/if}
</div>

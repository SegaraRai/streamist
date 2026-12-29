<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import { useCollectionList } from "#lib/library/use-library.svelte.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const data = useCollectionList(app.library, "artist");
</script>

<svelte:head>
  <title>{$t`Artists`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro title={$t`Artists`} description={$t`The voices and makers behind your collection.`} />
  <LoadState of={data}>
    {#snippet loading()}
      <CollectionGrid collections={data.placeholders} kind="artist" />
    {/snippet}
    {#snippet children(items)}
      {#if items.length}
        <CollectionGrid collections={items} kind="artist" ondraw={data.draw} />
      {:else}
        <EmptyLibrary />
      {/if}
    {/snippet}
  </LoadState>
</div>

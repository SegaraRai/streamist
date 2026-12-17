<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useClient } from "#lib/client-context.svelte.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionListPageData } from "#lib/library/page-loads.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";

  const client = useClient();

  const data = $derived(collectionListPageData(await getAppData(), "artist"));
  const artists = $derived(data.collections);
</script>

<svelte:head><title>{$t`Artists`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro title={$t`Artists`} description={$t`The voices and makers behind your collection.`} />
  {#if artists.length}
    <CollectionGrid collections={artists} />
  {:else if data.pending}
    <LibraryLoading />
  {:else}
    <EmptyLibrary />
  {/if}
</div>

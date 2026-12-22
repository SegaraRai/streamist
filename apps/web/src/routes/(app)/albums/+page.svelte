<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionListPageData } from "#lib/library/page-loads.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  const data = $derived(collectionListPageData(app.library.contents, "album"));
  const albums = $derived(data.collections);
</script>

<svelte:head><title>{$t`Albums`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro
    title={$t`Albums`}
    description={$plural(data.total, {
      one: "# album, ordered by most recently added.",
      other: "# albums, ordered by most recently added.",
    })}
  />
  {#if albums.length}
    <CollectionGrid collections={albums} />
  {:else if data.pending}
    <LibraryLoading />
  {:else}
    <EmptyLibrary />
  {/if}
</div>

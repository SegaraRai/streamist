<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import LoadFailed from "#lib/library/LoadFailed.svelte";
  import { useCollectionList } from "#lib/library/page-list.svelte.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const data = useCollectionList(app.library, "album");

  const albums = $derived(data.items);
</script>

<svelte:head><title>{$t`Albums`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro
    title={$t`Albums`}
    description={data.total === null
      ? $t`Loading…`
      : $plural(data.total, {
          one: "# album, ordered by most recently added.",
          other: "# albums, ordered by most recently added.",
        })}
  />
  {#if albums.length}
    <CollectionGrid collections={albums} kind="album" ondraw={data.draw} />
  {:else if data.failed}
    <LoadFailed onretry={data.retry} />
  {:else}
    <EmptyLibrary />
  {/if}
</div>

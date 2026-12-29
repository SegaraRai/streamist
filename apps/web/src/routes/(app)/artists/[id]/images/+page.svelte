<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useCollectionPage } from "#lib/library/collection-page.svelte.ts";
  import { collectionPath } from "#lib/library/collection-ref.ts";
  import FileManager from "#lib/library/FileManager.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const data = useCollectionPage(app, "artist", "/images");

  const collection = $derived(data.collection);
</script>

{#if collection}
  <FileManager
    owner={{ type: "artist", id: collection.id }}
    title={collection.title}
    backHref={collectionPath(collection)}
  />
{:else}
  <LoadState of={data}>
    {#snippet loading()}
      <LibraryLoading />
    {/snippet}
    <p {...style("p-8 text-center text-muted")}>
      {$t`Artist not found`}
    </p>
  </LoadState>
{/if}

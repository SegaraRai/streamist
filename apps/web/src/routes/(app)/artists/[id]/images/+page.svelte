<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useCollectionPage } from "#lib/library/collection-page.svelte.ts";
  import { collectionPath } from "#lib/library/collection-ref.ts";
  import FileManager from "#lib/library/FileManager.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import LoadFailed from "#lib/library/LoadFailed.svelte";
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
{:else if data.failed}
  <LoadFailed onretry={data.retry} />
{:else if data.pending}
  <LibraryLoading />
{:else}
  <p {...style("p-8 text-center text-muted")}>
    {$t`Artist not found`}
  </p>
{/if}

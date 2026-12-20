<script lang="ts">
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import ImageManager from "#lib/library/ImageManager.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionImagesPageData } from "#lib/library/page-loads.ts";
  import { useCollectionRedirect } from "#lib/library/redirect.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  const artistId = $derived(page.params.id ?? "");
  const data = $derived(collectionImagesPageData(await getAppData(), "artist", artistId));
  const collection = $derived(data.collection);

  const redirectState = useCollectionRedirect(app, {
    entityType: "artist",
    id: () => artistId,
    missing: () => !collection && !data.pending,
    suffix: "/images",
  });
</script>

{#if collection}
  <ImageManager
    owner={{ type: "artist", id: collection.id }}
    title={collection.title}
    backHref={`/artists/${encodeURIComponent(collection.id)}`}
    initialImages={data.images}
  />
{:else if data.pending || redirectState.checking}
  <LibraryLoading />
{:else}
  <p {...style("p-8 text-center text-muted")}>
    {$t`Artist not found`}
  </p>
{/if}

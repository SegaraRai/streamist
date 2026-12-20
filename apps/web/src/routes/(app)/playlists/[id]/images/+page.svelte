<script lang="ts">
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import ImageManager from "#lib/library/ImageManager.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionImagesPageData } from "#lib/library/page-loads.ts";

  const data = $derived(
    collectionImagesPageData(await getAppData(), "playlist", page.params.id ?? ""),
  );
  const collection = $derived(data.collection);
</script>

{#if collection}
  <ImageManager
    owner={{ type: "playlist", id: collection.id }}
    title={collection.title}
    backHref={`/playlists/${encodeURIComponent(collection.id)}`}
    initialImages={data.images}
  />
{:else if data.pending}
  <LibraryLoading />
{:else}
  <p {...style("p-8 text-center text-muted")}>
    {$t`Playlist not found`}
  </p>
{/if}

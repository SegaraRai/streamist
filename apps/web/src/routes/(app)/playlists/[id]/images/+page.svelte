<script lang="ts">
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ImageManager from "#lib/library/ImageManager.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionDetailPageData } from "#lib/library/page-loads.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  const data = $derived(collectionDetailPageData(app.library.contents, page.params.id ?? ""));
  const collection = $derived(data.detail?.collection);
</script>

{#if collection}
  <ImageManager
    owner={{ type: "playlist", id: collection.id }}
    title={collection.title}
    backHref={`/playlists/${encodeURIComponent(collection.id)}`}
  />
{:else if data.pending}
  <LibraryLoading />
{:else}
  <p {...style("p-8 text-center text-muted")}>
    {$t`Playlist not found`}
  </p>
{/if}

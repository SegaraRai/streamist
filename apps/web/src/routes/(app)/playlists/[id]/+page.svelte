<script lang="ts">
  import { page } from "$app/state";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionDetailPageData } from "#lib/library/page-loads.ts";
  import PlaylistActions from "#lib/library/PlaylistActions.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  const data = $derived(collectionDetailPageData(await getAppData(), page.params.id ?? ""));
  const collection = $derived(data.detail?.collection);
  const tracks = $derived(data.detail?.tracks ?? []);
  const entryIds = $derived(data.detail?.entryIds ?? []);
</script>

<svelte:head><title>{collection?.title ?? $t`Playlist`} · Streamist</title></svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero
      {collection}
      eyebrow={$t`Playlist`}
      subtitle={$plural(data.total, { one: "# track", other: "# tracks" })}
    >
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={!data.complete}
          onclick={() => {
            if (tracks[0]) {
              app.player.play(tracks[0], tracks, {
                source: {
                  kind: "playlist",
                  id: collection.id,
                },
              });
            }
          }}
        >
          <span {...style("icon-play-solid")}></span>
          {$t`Play`}
        </button>
        <PlaylistActions {collection} />
      {/snippet}
    </CollectionHero>
    <TrackList {tracks} {entryIds} playlistId={collection.id} />
  </div>
{:else if data.pending}
  <LibraryLoading />
{:else}
  <div {...style("page-container empty-state")}>
    <h1 {...style("not-found-title")}>
      {$t`Playlist not found`}
    </h1>
    <a href={client.href("/playlists")}>
      {$t`Return to playlists`}
    </a>
  </div>
{/if}

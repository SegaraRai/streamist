<script lang="ts">
  import { page } from "$app/state";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionActions from "#lib/library/CollectionActions.svelte";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionDetailPageData } from "#lib/library/page-loads.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  const data = $derived(collectionDetailPageData(await getAppData(), page.params.id ?? ""));
  const collection = $derived(data.detail?.collection);
  const tracks = $derived(data.detail?.tracks ?? []);
</script>

<svelte:head><title>{collection?.title ?? $t`Artist`} · Streamist</title></svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero
      {collection}
      eyebrow={$t`Artist`}
      subtitle={$plural(data.total, {
        one: "# track in your library",
        other: "# tracks in your library",
      })}
    >
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={!tracks.length || !data.complete}
          onclick={() => {
            if (tracks[0]) {
              app.player.play(tracks[0], tracks, {
                source: {
                  kind: "artist",
                  id: collection.id,
                },
              });
            }
          }}
        >
          <span {...style("icon-play-solid")}></span>
          {$t`Play`}
        </button>
        <CollectionActions {collection} />
      {/snippet}
    </CollectionHero>
    <section {...style("mt-15")}>
      <header {...style("section-heading-row")}>
        <h2>
          {$t`Popular in your library`}
        </h2>
      </header>
      <TrackList
        {tracks}
        source={{
          kind: "artist",
          id: collection.id,
        }}
      />
    </section>
  </div>
{:else if data.pending}
  <LibraryLoading />
{:else}
  <div {...style("page-container empty-state")}>
    <h1 {...style("not-found-title")}>
      {$t`Artist not found`}
    </h1>
    <a href={client.href("/artists")}>
      {$t`Return to artists`}
    </a>
  </div>
{/if}

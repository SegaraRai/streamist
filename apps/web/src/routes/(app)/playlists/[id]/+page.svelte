<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useCollectionPage } from "#lib/library/collection-page.svelte.ts";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import CollectionLoading from "#lib/library/CollectionLoading.svelte";
  import PlaylistActions from "#lib/library/PlaylistActions.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;
  const data = useCollectionPage(app, "playlist");

  const collection = $derived(data.collection);
  const entryIds = $derived(data.entryIds);
</script>

<svelte:head>
  <title>{collection?.title ?? $t`Playlist`} · Streamist</title>
</svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero
      {collection}
      eyebrow={$t`Playlist`}
      subtitle={
        data.total === null
          ? $t`Loading…`
          : $plural(data.total, { one: "# track", other: "# tracks" })
      }
    >
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={data.total === 0}
          onclick={() => {
            const source = {
              kind: "playlist",
              id: collection.id,
            } as const;
            if (!data.whole) {
              void app.player.playListed(app.library.tracksToPlay(collection), source);
            } else if (data.whole.tracks[0]) {
              app.player.play(data.whole.tracks[0], data.whole.tracks, {
                source,
              });
            }
          }}
        >
          <span {...style("icon-ui--play")}></span>
          {$t`Play`}
        </button>
        <PlaylistActions {collection} />
      {/snippet}
    </CollectionHero>
    <TrackList
      tracks={data.rows}
      queue={async () => data.whole?.tracks ?? (await app.library.tracksToPlay(collection))}
      source={{
        kind: "playlist",
        id: collection.id,
      }}
      {entryIds}
      playlistId={collection.id}
    />
    <!-- Show an error notice if some tracks failed to load. -->
    <LoadState of={data} />
  </div>
{:else}
  <LoadState of={data}>
    {#snippet loading()}
      <CollectionLoading kind="playlist" />
    {/snippet}
    <div {...style("page-container empty-state")}>
      <h1 {...style("not-found-title")}>
        {$t`Playlist not found`}
      </h1>
      <a href={client.href("/playlists")}>
        {$t`Return to playlists`}
      </a>
    </div>
  </LoadState>
{/if}

<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useCollectionPage } from "#lib/library/collection-page.svelte.ts";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import CollectionLoading from "#lib/library/CollectionLoading.svelte";
  import LoadFailed from "#lib/library/LoadFailed.svelte";
  import PlaylistActions from "#lib/library/PlaylistActions.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;
  const data = useCollectionPage(app, "playlist");

  const collection = $derived(data.collection);
  const tracks = $derived(data.tracks);
  const entryIds = $derived(data.entryIds);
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
          disabled={!(data.complete ? tracks.length : data.total)}
          onclick={() => {
            const source = {
              kind: "playlist",
              id: collection.id,
            } as const;
            if (!data.complete) {
              void app.player.playListed(app.library.tracksToPlay(collection), source);
            } else if (tracks[0]) {
              app.player.play(tracks[0], tracks, {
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
      queue={async () => (data.complete ? tracks : await app.library.tracksToPlay(collection))}
      {entryIds}
      playlistId={collection.id}
    />
    {#if data.failed}
      <LoadFailed onretry={data.retry} />
    {/if}
  </div>
{:else if data.failed}
  <LoadFailed onretry={data.retry} />
{:else if data.pending}
  <CollectionLoading kind="playlist" />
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

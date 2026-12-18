<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { tracksPageData } from "#lib/library/page-loads.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  const data = $derived(tracksPageData(await getAppData()));
  const tracks = $derived(data.tracks);
</script>

<svelte:head><title>{$t`Tracks`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro
    title={$t`Tracks`}
    description={$plural(data.total, {
      one: "# track ready to play.",
      other: "# tracks ready to play.",
    })}
  >
    {#snippet actions()}
      <button
        {...style("button-secondary")}
        type="button"
        disabled={!tracks.length || !data.complete}
        onclick={() => {
          if (!app.player.shuffle) {
            app.player.toggleShuffle();
          }
          const first = tracks[0];
          if (first) {
            app.player.play(first, tracks, {
              source: {
                kind: "library",
                id: null,
              },
            });
          }
        }}
      >
        <span {...style("icon-lucide--shuffle")}></span>
        {$t`Shuffle`}
      </button>
      <button
        {...style("button-primary")}
        type="button"
        disabled={!tracks.length || !data.complete}
        onclick={() => {
          const first = tracks[0];
          if (first) {
            app.player.play(first, tracks, {
              source: {
                kind: "library",
                id: null,
              },
            });
          }
        }}
      >
        <span {...style("icon-play-solid")}></span>
        {$t`Play all`}
      </button>
    {/snippet}
  </PageIntro>
  {#if tracks.length}
    <TrackList
      {tracks}
      source={{
        kind: "library",
        id: null,
      }}
    />
  {:else if data.pending}
    <LibraryLoading />
  {:else}
    <EmptyLibrary />
  {/if}
</div>

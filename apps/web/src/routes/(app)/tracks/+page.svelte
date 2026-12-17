<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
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
      one: "# song ready to play.",
      other: "# songs ready to play.",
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
            app.player.play(first, tracks);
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
            app.player.play(first, tracks);
          }
        }}
      >
        <span {...style("icon-play-solid")}></span>
        {$t`Play all`}
      </button>
    {/snippet}
  </PageIntro>
  {#if tracks.length}
    <TrackList {tracks} />
  {:else if data.pending}
    <LibraryLoading />
  {:else}
    <section {...style("empty-state")}>
      <h2>
        {$t`Your library is ready for its first track.`}
      </h2>
      <p>
        {$t`Import audio files or a CUE sheet to get started.`}
      </p>
      <a {...style("button-primary")} href={client.href("/upload")}>
        {$t`Import music`}
      </a>
    </section>
  {/if}
</div>

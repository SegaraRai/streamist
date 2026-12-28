<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { tracksPageData } from "#lib/library/page-loads.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import { watchLibrary } from "#lib/library/watch-library.svelte.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const { trackList: list } = app.library;

  const data = $derived(tracksPageData(app.library.contents));
  const remote = $derived(app.library.listsRemotely);
  /** Whether the server answered; where it fails, the device does. */
  const answered = $derived(remote && list.ready && !list.failed);
  const counted = $derived({
    total: answered ? list.items.length : data.total,
  });
  /** Tracks to show: from the server once it answered, and until then what the page came with. */
  const shown = $derived(
    !remote
      ? data.tracks
      : answered
        ? list.items
        : data.pending
          ? []
          : Array.from({ length: data.total }, (_, index) => data.tracks[index]),
  );
  const tracks = $derived(data.tracks);

  $effect(() => {
    if (remote) {
      list.open({
        kinds: ["track"],
      });
    }
  });

  watchLibrary(app.library, [list]);
</script>

<svelte:head><title>{$t`Tracks`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro
    title={$t`Tracks`}
    description={$plural(counted.total, {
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
          void app.player.playShuffled(tracks, {
            kind: "library",
            id: null,
          });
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
        <span {...style("icon-ui--play")}></span>
        {$t`Play all`}
      </button>
    {/snippet}
  </PageIntro>
  {#if shown.length}
    <TrackList
      tracks={shown}
      queue={data.complete ? tracks : undefined}
      ondraw={(start, end) => {
        if (remote) {
          list.draw(start, end);
        }
      }}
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

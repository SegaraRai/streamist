<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { queueOf, useTrackList } from "#lib/library/use-library.svelte.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const list = useTrackList(app.library);
  const everything = queueOf(app.library, () => ({
    of: "library",
  }));

  const playable = $derived((list.total ?? 0) > 0);

  const source = {
    kind: "library",
    id: null,
  } as const;
</script>

<svelte:head>
  <title>{$t`Tracks`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro
    title={$t`Tracks`}
    description={
      list.total === null
        ? $t`Loading…`
        : $plural(list.total, {
            one: "# track ready to play.",
            other: "# tracks ready to play.",
          })
    }
  >
    {#snippet actions()}
      <button
        {...style("button-secondary")}
        type="button"
        disabled={!playable}
        onclick={() => {
          void app.player.playListed(everything(), source, {
            shuffled: true,
          });
        }}
      >
        <span {...style("icon-lucide--shuffle")}></span>
        {$t`Shuffle`}
      </button>
      <button
        {...style("button-primary")}
        type="button"
        disabled={!playable}
        onclick={() => {
          void app.player.playListed(everything(), source);
        }}
      >
        <span {...style("icon-ui--play")}></span>
        {$t`Play all`}
      </button>
    {/snippet}
  </PageIntro>
  <LoadState of={list}>
    {#snippet loading()}
      <TrackList tracks={list.placeholders} />
    {/snippet}
    {#snippet children(items)}
      {#if items.length}
        <TrackList tracks={items} queue={everything} ondraw={list.draw} {source} />
      {:else}
        <EmptyLibrary />
      {/if}
    {/snippet}
  </LoadState>
</div>

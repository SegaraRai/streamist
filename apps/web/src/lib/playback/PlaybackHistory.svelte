<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import TrackActions from "#lib/library/TrackActions.svelte";
  import { useTracks } from "#lib/library/use-library.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { arrowKeysBetween } from "#lib/ui/arrow-focus.ts";
  import { FixedRows } from "#lib/ui/virtual/fixed-rows.svelte.ts";

  import PlaybackTrackLoading from "./PlaybackTrackLoading.svelte";
  import PlaybackTrackRow from "./PlaybackTrackRow.svelte";

  let {
    scrollRoot,
  }: {
    /** External scroll container element once bound. */
    scrollRoot?: HTMLElement | undefined;
  } = $props();

  const app = useApp();
  const playback = app.player.presentation;

  const playedIds = $derived([
    ...new Set(app.player.hub.session?.history?.map((item) => item.trackId) ?? []),
  ]);
  const trackOf = useTracks(app.library, () => playedIds);
  /** History entries; items without a track are still loading, and deleted tracks are omitted. */
  const items = $derived(
    playedIds.flatMap((id) => {
      const track = trackOf(id);
      return track === null ? [] : [{ id, track }];
    }),
  );
  const tracks = $derived(items.flatMap(({ track }) => track ?? []));

  const rows = new FixedRows({
    count: () => items.length,
    rowHeight: 64,
  });
</script>

<section aria-label={$t`Playback history`}>
  <header {...style("flex mb-3 items-center justify-between gap-3 now-playing-panel-inset")}>
    <h2 {...style("font-semibold")}>
      {$t`Recent activity`}
    </h2>
    <a
      {...style("inline-flex items-center gap-1.5 text-xs link-muted")}
      href={app.client.href("/history")}
    >
      {$t`View all`}
      <span {...style("icon-lucide--arrow-right")}></span>
    </a>
  </header>

  <div
    {@attach arrowKeysBetween("[role=listitem]")}
    {@attach rows.scrolledBy(scrollRoot)}
    {...style("relative h-(--vv-total)", {
      "--vv-row-height": `${rows.rowHeight}px`,
      "--vv-total": `${Math.max(rows.rowHeight, rows.totalHeight)}px`,
    })}
    role="list"
  >
    {#each rows.slice(items) as { item: { id, track }, index } (id)}
      <div
        {...style(
          "absolute inset-x-0 top-0 h-(--vv-row-height) translate-y-(--vv-item-offset) now-playing-panel-inset",
          { "--vv-item-offset": `${rows.offset(index)}px` },
        )}
        role="listitem"
      >
        {#if track}
          <PlaybackTrackRow {track} onplay={() => playback.play(track, tracks)}>
            {#snippet actions()}
              <TrackActions {track} context={`history-${index}`} />
            {/snippet}
          </PlaybackTrackRow>
        {:else}
          <PlaybackTrackLoading />
        {/if}
      </div>
    {:else}
      <p {...style("p-4 text-sm text-muted")}>
        {$t`No playback history yet.`}
      </p>
    {/each}
  </div>
</section>

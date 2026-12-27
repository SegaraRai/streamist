<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import TrackActions from "#lib/library/TrackActions.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { arrowKeysBetween } from "#lib/ui/arrow-focus.ts";
  import { FixedRows } from "#lib/ui/virtual/fixed-rows.svelte.ts";

  import PlaybackTrackRow from "./PlaybackTrackRow.svelte";

  let {
    scrollRoot,
  }: {
    /** External scroll container element once bound. */
    scrollRoot?: HTMLElement | undefined;
  } = $props();

  const app = useApp();
  const playback = app.player.presentation;

  const tracks = $derived.by(() => {
    const orderedIds = [
      ...new Set(app.player.hub.session?.history?.map((item) => item.trackId) ?? []),
    ];
    const byId = new Map(app.library.tracks.map((track) => [track.id, track]));
    return orderedIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  });

  const rows = new FixedRows({
    count: () => tracks.length,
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
    {#each rows.slice(tracks) as { item: track, index } (track.id)}
      <div
        {...style(
          "absolute inset-x-0 top-0 h-(--vv-row-height) translate-y-(--vv-item-offset) now-playing-panel-inset",
          { "--vv-item-offset": `${rows.offset(index)}px` },
        )}
        role="listitem"
      >
        <PlaybackTrackRow {track} onplay={() => playback.play(track, tracks)}>
          {#snippet actions()}
            <TrackActions {track} context={`history-${index}`} />
          {/snippet}
        </PlaybackTrackRow>
      </div>
    {:else}
      <p {...style("p-4 text-sm text-muted")}>
        {$t`No playback history yet.`}
      </p>
    {/each}
  </div>
</section>

<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import TrackActions from "#lib/library/TrackActions.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { arrowKeysBetween } from "#lib/ui/arrow-focus.ts";
  import { virtualWindow } from "#lib/ui/virtual-list.ts";
  import { virtualScrollViewport } from "#lib/ui/virtual-scroll.ts";

  import PlaybackTrackRow from "./PlaybackTrackRow.svelte";

  const ROW_HEIGHT = 64;

  let {
    scrollRoot,
  }: {
    scrollRoot?: HTMLElement;
  } = $props();

  const app = useApp();
  const playback = app.player.presentation;

  let viewportHeight = $state(256);
  let scrollTop = $state(0);

  function handleMeasurement(measurement: { scrollTop: number; viewportHeight: number }) {
    scrollTop = measurement.scrollTop;
    viewportHeight = measurement.viewportHeight;
  }

  const virtualOptions = $derived({
    root: scrollRoot,
    onMeasure: handleMeasurement,
  });
  const tracks = $derived.by(() => {
    const orderedIds = [
      ...new Set(app.player.hub.session?.history?.map((item) => item.trackId) ?? []),
    ];
    const byId = new Map(app.library.tracks.map((track) => [track.id, track]));
    return orderedIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  });
  const visibleWindow = $derived(
    virtualWindow(tracks.length, scrollTop, viewportHeight, ROW_HEIGHT, 3),
  );
  const visible = $derived(
    tracks.slice(visibleWindow.start, visibleWindow.end).map((track, offset) => ({
      track,
      visualIndex: visibleWindow.start + offset,
    })),
  );
</script>

<section aria-label={$t`Playback history`}>
  <header {...style("mb-3 now-playing-panel-inset")}>
    <h2 {...style("font-semibold")}>
      {$t`Recent activity`}
    </h2>
  </header>

  <div
    {@attach arrowKeysBetween("[role=listitem]")}
    {@attach virtualScrollViewport(virtualOptions)}
    {...style("relative h-(--vv-total)", {
      "--vv-total": `${Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT)}px`,
    })}
    role="list"
  >
    {#each visible as item (item.track.id)}
      <div
        {...style(
          "absolute inset-x-0 top-0 h-16 translate-y-(--vv-item-offset) now-playing-panel-inset",
          { "--vv-item-offset": `${item.visualIndex * ROW_HEIGHT}px` },
        )}
        role="listitem"
      >
        <PlaybackTrackRow track={item.track} onplay={() => playback.play(item.track, tracks)}>
          {#snippet actions()}
            <TrackActions track={item.track} context={`history-${item.visualIndex}`} />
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

<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { recentTrackIds } from "#lib/library/history.ts";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { arrowKeysBetween } from "#lib/ui/arrow-focus.ts";
  import { virtualWindow } from "#lib/ui/virtual-list.ts";
  import { virtualScrollViewport } from "#lib/ui/virtual-scroll.ts";

  import PlaybackTrackRow from "./PlaybackTrackRow.svelte";

  const app = useApp();
  const client = app.client;

  let { scrollRoot }: { scrollRoot?: HTMLElement } = $props();

  const playback = app.player.presentation;
  const rowHeight = 64;

  let viewportHeight = $state(256);
  let scrollTop = $state(0);

  function handleMeasurement(measurement: { scrollTop: number; viewportHeight: number }) {
    scrollTop = measurement.scrollTop;
    viewportHeight = measurement.viewportHeight;
  }

  const virtualOptions = $derived({ root: scrollRoot, onMeasure: handleMeasurement });
  // The history lives in this browser's storage: the server, and so the first render, has none.
  let mounted = $state(false);
  onMount(() => {
    mounted = true;
  });
  const tracks = $derived.by(() => {
    const ids = mounted && app.user ? recentTrackIds(client, app.user.id) : [];
    const currentId = playback.current?.id;
    const orderedIds = currentId ? [currentId, ...ids.filter((id) => id !== currentId)] : ids;
    const byId = new Map(app.library.tracks.map((track) => [track.id, track]));
    return orderedIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  });
  const visibleWindow = $derived(
    virtualWindow(tracks.length, scrollTop, viewportHeight, rowHeight, 3),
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
      "--vv-total": `${Math.max(rowHeight, tracks.length * rowHeight)}px`,
    })}
    role="list"
  >
    {#each visible as item (item.track.id)}
      <div
        {...style(
          "absolute inset-x-0 top-0 h-16 translate-y-(--vv-item-offset) now-playing-panel-inset",
          { "--vv-item-offset": `${item.visualIndex * rowHeight}px` },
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

<script lang="ts">
  import { Plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import { arrowKeysBetween } from "#lib/ui/arrow-focus.ts";
  import { overlayScrollbar } from "#lib/ui/overlay-scrollbar.ts";
  import { virtualWindow } from "#lib/ui/virtual-list.ts";
  import { virtualScrollViewport } from "#lib/ui/virtual-scroll.ts";

  import PlaybackTrackRow from "./PlaybackTrackRow.svelte";

  const app = useApp();

  let {
    mode,
    scrollRoot,
  }: {
    mode: "player" | "sidebar";
    scrollRoot?: HTMLElement;
  } = $props();

  const playback = app.player.presentation;
  const rowHeight = 64;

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
  // What plays after the current track; the tracks that played are the history's.
  const allItems = $derived(playback.queue.slice(playback.snapshot.currentIndex + 1));
  const renderedItems = $derived(allItems);
  const visibleWindow = $derived(
    virtualWindow(renderedItems.length, scrollTop, viewportHeight, rowHeight, 3),
  );
  const visible = $derived(
    renderedItems.slice(visibleWindow.start, visibleWindow.end).map((item, offset) => ({
      ...item,
      visualIndex: visibleWindow.start + offset,
    })),
  );

  const queueRoot = style.ref("queue");
</script>

<section
  {...style(queueRoot, {
    "data-[mode=player]:": "flex min-h-0 flex-1 flex-col",
  })}
  aria-label={$t`Play queue`}
  data-mode={mode}
  data-scroll-root={scrollRoot ? true : undefined}
>
  <header
    {...style("flex mb-3 items-end justify-between gap-3", {
      [queueRoot("data-[mode=sidebar]")]: "now-playing-panel-inset",
    })}
  >
    <h2 {...style("font-semibold")}>
      {$t`Up next`}
    </h2>
    <small {...style("text-muted")}>
      <Plural value={allItems.length} one="# track" other="# tracks" />
    </small>
  </header>

  <div
    use:arrowKeysBetween={"[role=listitem]"}
    use:overlayScrollbar={mode === "player"}
    use:virtualScrollViewport={virtualOptions}
    {...style("relative", {
      [queueRoot("data-[mode=player]")]: "overflow-y-auto min-h-0 flex-1",
      [queueRoot("data-scroll-root")]: "h-(--container-height)",
      "--container-height": `${Math.max(rowHeight, renderedItems.length * rowHeight)}px`,
    })}
    role="list"
    aria-label={$t`Upcoming tracks`}
  >
    <div
      {...style("relative h-(--vv-total) min-h-px", {
        "--vv-total": `${renderedItems.length * rowHeight}px`,
      })}
    >
      {#each visible as item (item.entryId)}
        <div
          {...style("absolute inset-x-0 top-0 h-16 px-2 translate-y-(--vv-item-offset)", {
            [queueRoot("data-[mode=sidebar]")]: "now-playing-panel-inset",
            "--vv-item-offset": `${item.visualIndex * rowHeight}px`,
          })}
          role="listitem"
        >
          <PlaybackTrackRow
            track={item.track}
            onplay={() => {
              void app.player.skipTo(item.entryId);
            }}
          >
            {#snippet actions()}
              <ActionMenu
                id={`queue-track-actions-${String(item.entryId)}`}
                label={$t`Actions for ${item.track.title}`}
                plain
              >
                {#snippet trigger()}
                  <span {...style("icon-lucide--ellipsis flex-none text-lg")}></span>
                {/snippet}
                <button
                  {...style("action-menu-item")}
                  type="button"
                  onclick={() => {
                    playback.playNextAfterCurrent(item.track);
                  }}
                >
                  <span {...style("icon-lucide--list-start")}></span>
                  {$t`Play next`}
                </button>
                <button
                  {...style("action-menu-item")}
                  type="button"
                  disabled={item.visualIndex === 0}
                  onclick={() => {
                    const above = allItems[item.visualIndex - 1];
                    if (above) {
                      playback.moveInQueue(item.entryId, above.index);
                    }
                  }}
                >
                  <span {...style("icon-lucide--arrow-up")}></span>
                  {$t`Move track up`}
                </button>
                <button
                  {...style("action-menu-item")}
                  type="button"
                  disabled={item.visualIndex === allItems.length - 1}
                  onclick={() => {
                    const below = allItems[item.visualIndex + 1];
                    if (below) {
                      // Without this entry, the one below stands one place earlier.
                      playback.moveInQueue(item.entryId, below.index);
                    }
                  }}
                >
                  <span {...style("icon-lucide--arrow-down")}></span>
                  {$t`Move track down`}
                </button>
                <button
                  {...style("action-menu-item")}
                  type="button"
                  onclick={() => {
                    playback.removeFromQueue(item.entryId);
                  }}
                >
                  <span {...style("icon-lucide--trash-2")}></span>
                  {$t`Remove`}
                </button>
              </ActionMenu>
            {/snippet}
          </PlaybackTrackRow>
        </div>
      {:else}
        <p {...style("p-4 text-muted")}>
          {playback.current ? $t`Nothing is queued after this track.` : $t`Nothing is queued.`}
        </p>
      {/each}
    </div>
  </div>
</section>

<script lang="ts">
  import { Plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { trackSubject } from "#lib/library/menu-subject.ts";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import { useTracks } from "#lib/library/use-library.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import { arrowKeysBetween } from "#lib/ui/arrow-focus.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import { FixedRows } from "#lib/ui/virtual/fixed-rows.svelte.ts";

  import PlaybackTrackLoading from "./PlaybackTrackLoading.svelte";
  import PlaybackTrackRow from "./PlaybackTrackRow.svelte";

  let {
    mode,
    scrollRoot,
  }: {
    mode: "player" | "sidebar";
    /** External scroll container when rendered in the sidebar; in player mode the queue scrolls itself. */
    scrollRoot?: HTMLElement | undefined;
  } = $props();

  const app = useApp();
  const playback = app.player.presentation;

  const allItems = $derived(app.player.upcoming);
  // Includes queued tracks not yet loaded into the current partial library snapshot.
  const total = $derived(app.player.upcomingCount);
  const currentIndex = $derived(playback.queue[playback.snapshot.currentIndex]?.index ?? -1);

  const rows = new FixedRows({
    count: () => allItems.length,
    rowHeight: 64,
  });

  // Each queue entry resolves its own track from the cache.
  useTracks(app.library, () => rows.slice(allItems).map(({ item }) => item.trackId));

  const queueRoot = style.ref("queue");
</script>

<section
  {...style(queueRoot, {
    "data-[mode=player]:": "flex min-h-0 flex-1 flex-col",
  })}
  aria-label={$t`Play queue`}
  data-mode={mode}
>
  <!-- The full player shows the current track next to the queue. -->
  {#if mode === "sidebar" && playback.current}
    {const track = $derived(playback.current)}
    <div {...style("mb-6 now-playing-panel-inset")}>
      <h2 {...style("mb-3 font-semibold")}>
        {$t`Playing now`}
      </h2>
      <PlaybackTrackRow
        {track}
        current
        playing={playback.playing}
        showDuration
        onplay={() => {
          void playback.toggle();
        }}
      >
        {#snippet actions()}
          <TrackActions {track} context="queue-current" />
        {/snippet}
      </PlaybackTrackRow>
    </div>
  {/if}
  <header
    {...style("flex mb-3 items-end justify-between gap-3", {
      [queueRoot("data-[mode=sidebar]")]: "now-playing-panel-inset",
    })}
  >
    <h2 {...style("font-semibold")}>
      {$t`Up next`}
    </h2>
    <small {...style("text-muted")}>
      <Plural value={total} one="# track" other="# tracks" />
    </small>
  </header>

  <div
    {@attach arrowKeysBetween("[role=listitem]")}
    {@attach scrollbar(mode === "player")}
    {@attach rows.scrolledBy(mode === "player" ? "self" : scrollRoot)}
    {...style("relative", {
      [queueRoot("data-[mode=player]")]:
        "overflow-y-auto [overscroll-behavior:var(--queue-overscroll-behavior,auto)] min-h-0 flex-1",
      [queueRoot("data-[mode=sidebar]")]: "h-(--container-height)",
      "--container-height": `${Math.max(rows.rowHeight, rows.offset(total))}px`,
    })}
    role="list"
    aria-label={$t`Upcoming tracks`}
  >
    <div
      {...style("relative h-(--vv-total) min-h-px", {
        "--vv-row-height": `${rows.rowHeight}px`,
        "--vv-total": `${rows.offset(total)}px`,
      })}
    >
      {#each rows.slice(allItems) as { item, index: place } (item.entryId)}
        <div
          {...style(
            "absolute inset-x-0 top-0 h-(--vv-row-height) px-2 translate-y-(--vv-item-offset)",
            {
              [queueRoot("data-[mode=sidebar]")]: "now-playing-panel-inset",
              "--vv-item-offset": `${rows.offset(place)}px`,
            },
          )}
          role="listitem"
        >
          {#if item.track}
            {const track = $derived(item.track)}
            <PlaybackTrackRow
              {track}
              showDuration
              onplay={() => {
                void app.player.skipTo(item.entryId);
              }}
            >
              {#snippet actions()}
                <ActionMenu
                  id={`queue-track-actions-${String(item.entryId)}`}
                  label={$t`Actions for ${track.title}`}
                  plain
                  fillsRow
                  subject={trackSubject(track)}
                >
                  {#snippet trigger()}
                    <span {...style("icon-lucide--ellipsis flex-none text-lg")}></span>
                  {/snippet}
                  <button
                    {...style("action-menu-item")}
                    type="button"
                    onclick={() => {
                      playback.playNextAfterCurrent(track);
                    }}
                  >
                    <span {...style("icon-lucide--list-start")}></span>
                    {$t`Play next`}
                  </button>
                  <button
                    {...style("action-menu-item")}
                    type="button"
                    disabled={place === 0 || item.index <= currentIndex}
                    onclick={() => {
                      const above = allItems[place - 1];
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
                    disabled={
                      place === allItems.length - 1 ||
                      (allItems[place + 1]?.index ?? -1) <= currentIndex
                    }
                    onclick={() => {
                      const below = allItems[place + 1];
                      if (below) {
                        // Moving past `below` uses `below.index` because removing the current entry shifts it up by one.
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
          {:else}
            <PlaybackTrackLoading showDuration />
          {/if}
        </div>
      {:else}
        <p
          {...style("py-4 text-muted", {
            [queueRoot("data-[mode=player]")]: "px-4",
            [queueRoot("data-[mode=sidebar]")]: "now-playing-panel-inset",
          })}
        >
          {#if !playback.current}
            {$t`Nothing is queued.`}
          {:else if playback.repeat === "off"}
            {$t`Nothing is queued after this track.`}
          {:else}
            {$t`This track repeats.`}
          {/if}
        </p>
      {/each}
    </div>
  </div>
</section>

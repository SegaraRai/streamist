<script lang="ts">
  import type { Track } from "@streamist/client";
  import { style, type StyleProps } from "stillwind/svelte";
  import { untrack, type Snippet } from "svelte";

  import type { TrackSwipe } from "./track-swipe.svelte.ts";

  let {
    swipe,
    track,
    wide = false,
    pane,
    class: className,
    style: inline,
  }: StyleProps & {
    swipe: TrackSwipe;
    track: Track;
    /** Moves tracks by the width of the screen instead of clipping them at this element. */
    wide?: boolean;
    /** Draws a track; only the current one takes part in view transitions. */
    pane: Snippet<[track: Track, current: boolean]>;
  } = $props();

  const gap = 16;
  let viewport = $state<HTMLElement>();

  untrack(() => swipe).distance = () =>
    wide ? innerWidth : (viewport?.clientWidth ?? innerWidth) + gap;

  // Keyed by track, so that a neighbor keeps its loaded artwork when it becomes the current one.
  const panes = $derived.by(() => {
    const { previous, next } = swipe.neighbors;
    return [
      ...(previous
        ? [
            {
              key:
                previous.track.id === next?.track.id
                  ? `previous:${previous.track.id}`
                  : previous.track.id,
              track: previous.track,
              slot: -1,
            },
          ]
        : []),
      {
        key: track.id,
        track,
        slot: 0,
      },
      ...(next
        ? [
            {
              // The same track may be queued again right after itself.
              key: next.track.id === track.id ? `next:${next.track.id}` : next.track.id,
              track: next.track,
              slot: 1,
            },
          ]
        : []),
    ];
  });
</script>

<div
  bind:this={viewport}
  {...style(
    "relative min-w-0 data-[wide=false]:overflow-hidden",
    {
      "--swipe-distance": wide ? "100vw" : `calc(100% + ${gap}px)`,
      "--swipe-offset": `${swipe.offset}px`,
      "--swipe-duration": `${swipe.duration}ms`,
    },
    style.forward({ class: className, style: inline ?? null }),
  )}
  data-wide={wide}
>
  {#each panes as { key, track: shown, slot } (key)}
    <div
      {...style(
        "w-full min-w-0 data-[slot=0]:relative",
        "not-data-[slot=0]:absolute not-data-[slot=0]:inset-x-0 not-data-[slot=0]:top-0 not-data-[slot=0]:data-[moving=false]:invisible",
        "data-[moving=true]:will-change-transform data-[moving=true]:[transform:translateX(calc(var(--slot)*var(--swipe-distance)+var(--swipe-offset)))] data-[moving=true]:[transition:transform_var(--swipe-duration)_cubic-bezier(0.2,0,0,1)]",
        { "--slot": String(slot) },
      )}
      inert={slot !== 0}
      aria-hidden={slot !== 0 || undefined}
      data-slot={slot}
      data-moving={swipe.moving}
    >
      {@render pane(shown, slot === 0)}
    </div>
  {/each}
</div>

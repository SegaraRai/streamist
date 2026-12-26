<script lang="ts">
  import type { Lyrics } from "@streamist/core/media";
  import { style, type StyleProps } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  import { currentLyricsLine } from "./lyrics-line.svelte.ts";
  import { ScrollHold } from "./scroll-hold.ts";

  let {
    lyrics,
    scrollRoot,
    follow = true,
    class: className,
    style: inline,
  }: StyleProps & {
    /** Those of the current track. */
    lyrics: Lyrics;
    /** What scrolls the lyrics, once it is bound. */
    scrollRoot: HTMLElement | undefined;
    /** Keep the line that is sung in the middle, unless the user scrolls. */
    follow?: boolean;
  } = $props();

  const playback = useApp().player.presentation;
  const line = currentLyricsLine(playback);

  let list = $state<HTMLElement>();
  let shown = false;

  const hold = new ScrollHold(() => {
    if (follow) {
      center(line.index);
    }
  });

  function center(index: number, instant = false) {
    const element = list?.children[Math.max(0, index)];
    if (!scrollRoot || !element) {
      return;
    }
    const { top, height } = element.getBoundingClientRect();
    const start = scrollRoot.scrollTop - scrollRoot.getBoundingClientRect().top;
    const { clientHeight } = scrollRoot;
    let target = start + top - (clientHeight - height) / 2;
    // A scroller of several pages stays on the one with the lyrics.
    const page = element.closest("[data-page]")?.getBoundingClientRect();
    if (page) {
      target = Math.max(start + page.top, Math.min(target, start + page.bottom - clientHeight));
    }
    scrollRoot.scrollTo({
      top: target,
      behavior:
        instant || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  $effect(() => {
    if (!scrollRoot || !lyrics.lines) {
      return undefined;
    }
    return hold.watch(scrollRoot, () => follow);
  });

  $effect(() => {
    const { index } = line;
    if (follow && list && scrollRoot && lyrics.lines && !hold.held) {
      center(index, !shown);
    }
    shown = true;
  });

  function seek(startMs: number) {
    // Selecting the words of a line ends in a click on it too.
    if (getSelection()?.type === "Range") {
      return;
    }
    hold.release();
    playback.seek(startMs / 1000);
    center(line.index);
  }
</script>

{#if lyrics.lines}
  <div bind:this={list} {...style(style.forward({ class: className, style: inline ?? null }))}>
    {#each lyrics.lines as { startMs, text }, index (index)}
      {#if text}
        <button
          {...style(
            "block w-full py-1.5 text-left text-muted whitespace-pre-wrap transition-colors duration-300 select-text",
            "aria-current:text-ink actionable:ah:text-ink",
          )}
          type="button"
          aria-current={index === line.index ? "true" : undefined}
          onclick={() => {
            seek(startMs);
          }}
        >
          {text}
        </button>
      {:else}
        <div {...style("h-[1em]")} aria-hidden="true"></div>
      {/if}
    {/each}
  </div>
{:else}
  <p
    {...style(
      "whitespace-pre-wrap select-text",
      style.forward({ class: className, style: inline ?? null }),
    )}
  >
    {lyrics.text}
  </p>
{/if}

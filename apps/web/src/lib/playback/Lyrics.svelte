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
    detached = $bindable(false),
    class: className,
    style: inline,
  }: StyleProps & {
    /** Parsed lyrics for the currently playing track. */
    lyrics: Lyrics;
    /** Scroll container element once bound. */
    scrollRoot: HTMLElement | undefined;
    /** Automatically centers the active lyric line unless `detached`. */
    follow?: boolean;
    /**
     * True after the user scrolls away from the active line. Set to false to return to it. Seeking
     * from a line, another track's lyrics, and turning `follow` off also reset it.
     */
    detached?: boolean;
  } = $props();

  const playback = useApp().player.presentation;
  const line = currentLyricsLine(playback);
  // Reading `lyrics` depends on the whole playback snapshot, which changes with every position
  // report. The derived value keeps the effects below from starting over each time.
  const lines = $derived(lyrics.lines);

  let list = $state<HTMLElement>();
  let shown = false;
  let lastIndex = -1;
  /** True when the user's own scroll, rather than a request to resume, reset `detached`. */
  let returned = false;

  const hold = new ScrollHold({
    onscroll() {
      const away = follow && !nearActive();
      returned = detached && !away;
      detached = away;
    },
    onsettle() {
      if (follow && !detached) {
        center(line.index);
      }
    },
  });

  /** Scroll offset that centers a line as far as the content allows. */
  function centeredTop(index: number): number | null {
    const element = list?.children[Math.max(0, index)];
    if (!scrollRoot || !element) {
      return null;
    }
    const { top, height } = element.getBoundingClientRect();
    const start = scrollRoot.scrollTop - scrollRoot.getBoundingClientRect().top;
    const { clientHeight } = scrollRoot;
    let target = start + top - (clientHeight - height) / 2;
    // Clamp scroll target within the enclosing `[data-page]` section in multi-page scrollers.
    const page = element.closest("[data-page]")?.getBoundingClientRect();
    if (page) {
      target = Math.max(start + page.top, Math.min(target, start + page.bottom - clientHeight));
    }
    return Math.max(0, Math.min(target, scrollRoot.scrollHeight - clientHeight));
  }

  /**
   * Whether the active line is close to where auto-scroll would put it. The range covers more than a
   * step of a mouse wheel, so that scrolling back by wheel always ends within it.
   */
  function nearActive(): boolean {
    const target = centeredTop(line.index);
    return (
      !scrollRoot ||
      target === null ||
      Math.abs(scrollRoot.scrollTop - target) <= scrollRoot.clientHeight / 6
    );
  }

  function center(index: number, instant = false) {
    const top = centeredTop(index);
    if (top === null) {
      return;
    }
    scrollRoot?.scrollTo({
      top,
      behavior:
        instant || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  $effect(() => {
    if (!scrollRoot || !lines) {
      return undefined;
    }
    const stop = hold.watch(scrollRoot, () => follow);
    return () => {
      stop();
      detached = false;
    };
  });

  $effect(() => {
    if (!follow) {
      detached = false;
    }
  });

  // A request to resume takes effect at once, even while the user's scroll is still settling.
  $effect(() => {
    if (!detached && !returned) {
      hold.release();
    }
    returned = false;
  });

  $effect(() => {
    const { index } = line;
    const moved = index !== lastIndex;
    lastIndex = index;
    // The music caught up with where the user stopped, so follow it from there.
    if (detached && moved && !hold.held && nearActive()) {
      detached = false;
    }
    if (follow && list && scrollRoot && lines && !detached && !hold.held) {
      center(index, !shown);
    }
    shown = true;
  });

  function seek(startMs: number) {
    // Ignore clicks resulting from text selection drags.
    if (getSelection()?.type === "Range") {
      return;
    }
    hold.release();
    detached = false;
    playback.seek(startMs / 1000);
    center(line.index);
  }
</script>

{#if lines}
  <div bind:this={list} {...style(style.forward({ class: className, style: inline }))}>
    {#each lines as { startMs, text }, index (index)}
      {#if text}
        <button
          {...style(
            "block w-full text-left text-muted whitespace-pre-wrap transition-colors duration-300 select-text lyrics-line",
            "aria-current:text-ink actionable:ah:text-ink",
          )}
          type="button"
          aria-current={index === line.index ? "true" : undefined}
          onclick={() => {
            seek(startMs);
          }}
        >
          <!-- Lines that share a timestamp, such as a translation, are joined by line breaks. -->
          {#each text.split("\n") as part}
            <span {...style("lyrics-line-part")}>{part}</span>
          {/each}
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
      style.forward({ class: className, style: inline }),
    )}
  >
    {lyrics.text}
  </p>
{/if}

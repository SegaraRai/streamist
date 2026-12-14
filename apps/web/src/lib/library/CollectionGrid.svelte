<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { collectionTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import type { Collection } from "#lib/types.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { virtualGridWindowIncludingIndex } from "#lib/ui/virtual-list.ts";

  import { collectionSubtitleParts, localizedTrackSubtitle } from "./collection-subtitle";

  const app = useApp();
  const client = app.client;

  let { collections }: { collections: Collection[] } = $props();

  let container = $state<HTMLDivElement>();
  let visibleGrid = $state<HTMLDivElement>();
  let columns = $state(1);
  let rowHeight = $state(240);
  let rowGap = $state(24);
  let scrollTop = $state(0);
  let viewportHeight = $state(768);
  const transitionIndex = $derived(
    collections.findIndex(
      (item) => app.collectionViewTransitionTarget === `${item.kind}:${item.id}`,
    ),
  );
  const window = $derived(
    virtualGridWindowIncludingIndex(
      collections.length,
      columns,
      scrollTop,
      viewportHeight,
      rowHeight,
      transitionIndex,
    ),
  );
  const visible = $derived(
    collections.slice(window.start, window.end).map((item, offset) => ({
      item,
      index: window.start + offset,
    })),
  );
  const rowCount = $derived(Math.ceil(collections.length / Math.max(1, columns)));
  const totalHeight = $derived(Math.max(0, rowCount * rowHeight - rowGap));

  onMount(() => {
    let frame = 0;
    const measureNow = () => {
      if (!container) {
        return;
      }
      const bounds = container.getBoundingClientRect();
      scrollTop = Math.max(0, -bounds.top);
      viewportHeight = globalThis.innerHeight;
      if (!visibleGrid) {
        return;
      }
      const styles = getComputedStyle(visibleGrid);
      const measuredColumns = styles.gridTemplateColumns.split(" ").filter(Boolean).length;
      if (measuredColumns > 0) {
        columns = measuredColumns;
      }
      const measuredGap = Number.parseFloat(styles.rowGap);
      if (Number.isFinite(measuredGap)) {
        rowGap = measuredGap;
      }
      const cards = visibleGrid.querySelectorAll<HTMLElement>(":scope > article");
      const first = cards[0]?.getBoundingClientRect();
      if (!first?.height) {
        return;
      }
      const nextRow = Array.from(cards)
        .slice(1)
        .map((card) => card.getBoundingClientRect())
        .find((card) => card.top > first.top + 1);
      rowHeight = nextRow ? nextRow.top - first.top : first.height + rowGap;
    };
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureNow);
    };
    const observer = new ResizeObserver(measure);
    if (container) {
      observer.observe(container);
    }
    if (visibleGrid) {
      observer.observe(visibleGrid);
    }
    globalThis.addEventListener("scroll", measure, { passive: true });
    globalThis.addEventListener("resize", measure, { passive: true });
    measureNow();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      globalThis.removeEventListener("scroll", measure);
      globalThis.removeEventListener("resize", measure);
    };
  });

  function prepareTransition(item: Collection) {
    app.collectionViewTransitionTarget = `${item.kind}:${item.id}`;
  }

  const gridItem = style.ref("grid-item");
</script>

<div
  bind:this={container}
  {...style("relative h-(--vv-total) min-h-px", {
    "--vv-total": `${totalHeight}px`,
    "--vv-offset": `${window.startRow * rowHeight}px`,
  })}
  role="list"
>
  <div
    bind:this={visibleGrid}
    {...style(
      "grid grid-cols-[repeat(auto-fill,minmax(min(10rem,45%),1fr))] gap-x-collection-gap gap-y-6 translate-y-(--vv-offset)",
      "data-[count=4]:grid-cols-[repeat(auto-fit,minmax(min(10rem,45%),1fr))] max-sm:grid-cols-2",
    )}
    data-count={collections.length}
  >
    {#each visible as entry (entry.item.id)}
      {@const item = entry.item}
      {@const subtitle = collectionSubtitleParts(
        item.kind === "album"
          ? item.subtitle
          : localizedTrackSubtitle(
              item.subtitle,
              $plural(item.trackIds.length, { one: "# track", other: "# tracks" }),
            ),
      )}
      <article
        {...style(gridItem, "relative min-w-0 [overflow-clip-margin:2rem]")}
        role="listitem"
        aria-posinset={entry.index + 1}
        aria-setsize={collections.length}
        data-collection-transition-target={app.collectionViewTransitionTarget ===
          `${item.kind}:${item.id}`}
      >
        <div {...style("relative")}>
          <a
            {...style(
              "block w-full p-0 bg-transparent rounded-artwork transition-[filter] duration-200",
              { [gridItem("hover")]: "actionable:brightness-110" },
            )}
            href={client.href(`/${item.kind}s/${encodeURIComponent(item.id)}`)}
            onclick={() => {
              prepareTransition(item);
            }}
          >
            <span
              {...style("block", {
                "collection-target:": collectionTransition.for("artwork"),
              })}
            >
              <Artwork
                id={item.id}
                title={item.title}
                accent={item.accent}
                artwork={item.artwork}
                kind={item.kind}
              />
            </span>
          </a>
          <button
            {...style(
              "absolute right-3 bottom-3 opacity-0 shadow-floating-control translate-y-2 button-playback-accent button-size-lg max-sm:hidden",
              { [gridItem("hover")]: "actionable:opacity-100 actionable:translate-y-0" },
            )}
            type="button"
            aria-label={$t`Play ${item.title}`}
            onclick={() => {
              const tracks = app.library.tracksFor(item.trackIds);
              if (tracks[0]) {
                app.player.play(tracks[0], tracks);
              }
            }}
          >
            <span {...style("text-lg icon-play-solid")}></span>
          </button>
        </div>
        <div {...style("grid h-20 w-full pt-3 content-start gap-1 text-left")}>
          <a
            {...style("w-fit max-w-full text-left bg-transparent")}
            href={client.href(`/${item.kind}s/${encodeURIComponent(item.id)}`)}
            onclick={() => {
              prepareTransition(item);
            }}
          >
            <strong
              {...style("line-clamp-2 leading-snug", {
                "collection-target:": collectionTransition.for("title"),
              })}
            >
              {item.title}
            </strong>
          </a>
          <span
            {...style("block truncate text-xs", {
              "collection-target:": collectionTransition.for("subtitle"),
            })}
          >
            {#if item.kind === "album" && item.primaryArtistId}
              <a
                {...style("link-muted")}
                href={client.href(`/artists/${encodeURIComponent(item.primaryArtistId)}`)}
              >
                {subtitle.label}
              </a>
            {:else}
              <span {...style("text-muted")}>
                {subtitle.label}
              </span>
            {/if}
            {#if subtitle.metadata}
              <span {...style("text-muted")}>
                {subtitle.metadata}
              </span>
            {/if}
          </span>
        </div>
      </article>
    {/each}
  </div>
</div>

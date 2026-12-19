<script lang="ts" module>
  /** The columns a grid last had in this browser, from which the next one starts. */
  let lastColumns: number | null = null;
</script>

<script lang="ts">
  import { PART_LIST_LENGTH } from "@streamist/core";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, tick } from "svelte";

  import { collectionTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import type { Collection } from "#lib/types.ts";
  import { arrowItem, arrowTarget, focusVirtualItem, isListKey } from "#lib/ui/arrow-focus.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import {
    isPointerContextMenu,
    openActionMenuAt,
    openActionMenuFrom,
  } from "#lib/ui/context-menu.ts";
  import { virtualGridWindowIncludingIndex } from "#lib/ui/virtual-list.ts";

  import CollectionActions from "./CollectionActions.svelte";
  import PlaylistActions from "./PlaylistActions.svelte";

  const app = useApp();
  const client = app.client;

  let {
    collections: allCollections,
    context,
    rows,
  }: {
    collections: Collection[];
    context?: string;
    /** Shows only as many collections as fill this many rows at the grid's width. */
    rows?: number;
  } = $props();

  // One menu serves every card: a right click points it at the card it was made on.
  let menuHost = $state<HTMLElement>();
  let menuTarget = $state<Collection | null>(null);
  // The card keeps its hover look while its menu is open, as a row does with its own menu.
  let menuOpen = $state(false);
  let dialogOpen = $state(false);

  async function openMenu(event: MouseEvent, item: Collection) {
    if (event.defaultPrevented || !isPointerContextMenu(event)) {
      return;
    }
    event.preventDefault();
    // The menu key and Shift+F10 open the menu at the card's button instead of the pointer.
    const button =
      event.button === 2
        ? null
        : (event.currentTarget as Element).querySelector<HTMLElement>("[data-card-menu]");
    await showMenu(item, (menu) =>
      button ? openActionMenuFrom(menu, button) : openActionMenuAt(menu, event),
    );
  }

  async function showMenu(item: Collection, open: (menu: Element) => void) {
    menuTarget = item;
    await tick();
    const menu = menuHost?.querySelector("[data-action-menu]");
    if (menu) {
      open(menu);
    }
  }

  let container = $state<HTMLDivElement>();
  let visibleGrid = $state<HTMLDivElement>();
  /** Null until the browser has measured the grid, which the server cannot. */
  let measuredColumns = $state(lastColumns);
  const columns = $derived(measuredColumns ?? 1);
  const collections = $derived(
    rows ? allCollections.slice(0, Math.max(1, columns) * rows) : allCollections,
  );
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
    measuredColumns === null && transitionIndex < PART_LIST_LENGTH
      ? // However many columns there are, the screen is filled.
        {
          start: 0,
          end: PART_LIST_LENGTH,
          startRow: 0,
        }
      : virtualGridWindowIncludingIndex(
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

  function measureNow() {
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
    const columnCount = styles.gridTemplateColumns.split(" ").filter(Boolean).length;
    if (columnCount > 0) {
      measuredColumns = lastColumns = columnCount;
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
  }

  function keyDown(event: KeyboardEvent) {
    const card = arrowItem(event, "article");
    if (!card || !container) {
      return;
    }
    const index = arrowTarget(event.key, Number(card.ariaPosInSet) - 1, {
      count: collections.length,
      columns,
    });
    if (index !== undefined) {
      focusVirtualItem(event, card, {
        list: container,
        offset: Math.floor(index / columns) * rowHeight,
        size: rowHeight - rowGap,
        measure: measureNow,
        find: () => visibleGrid?.querySelector(`[aria-posinset="${index + 1}"]`) ?? null,
      });
    } else if (isListKey(event.key, { columns })) {
      event.preventDefault();
    }
  }

  onMount(() => {
    let frame = 0;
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
    // Until it is measured, the grid is as high as the cards it draws.
    "--vv-total": measuredColumns === null ? "auto" : `${totalHeight}px`,
    "--vv-offset": `${window.startRow * rowHeight}px`,
  })}
  role="list"
  onkeydown={keyDown}
>
  <div
    bind:this={visibleGrid}
    {...style(
      "grid grid-cols-[repeat(auto-fill,minmax(min(10rem,45%),1fr))] gap-x-collection-gap gap-y-6 translate-y-(--vv-offset)",
      "max-sm:grid-cols-2",
    )}
  >
    {#each visible as entry (entry.item.id)}
      {const item = $derived(entry.item)}
      <article
        {...style(gridItem, "relative min-w-0 [overflow-clip-margin:2rem]")}
        role="listitem"
        aria-posinset={entry.index + 1}
        aria-setsize={collections.length}
        data-collection-transition-target={app.collectionViewTransitionTarget ===
          `${item.kind}:${item.id}`}
        data-menu-open={(menuOpen || dialogOpen) && menuTarget?.id === item.id}
        oncontextmenu={(event) => {
          void openMenu(event, item);
        }}
      >
        <div {...style("relative")}>
          <a
            {...style(
              "block w-full p-0 bg-transparent transition-[filter] duration-200 artwork-shape",
              {
                [gridItem("or(hover,data-[menu-open=true])")]: "actionable:brightness-110",
              },
            )}
            href={client.href(`/${item.kind}s/${encodeURIComponent(item.id)}`)}
            data-kind={item.kind}
            aria-label={item.title}
            onclick={() => {
              prepareTransition(item);
            }}
          >
            <span
              {...style("block", {
                "collection-target:": collectionTransition.for("artwork"),
              })}
            >
              <Artwork id={item.id} title={item.title} artwork={item.artwork} kind={item.kind} />
            </span>
          </a>
          <button
            {...style(
              "absolute right-3 bottom-3 opacity-0 shadow-floating-control translate-y-2 button-playback-accent button-size-lg max-sm:hidden",
              {
                "focus-visible:": "actionable:opacity-100 actionable:translate-y-0",
                [gridItem("or(hover,data-[menu-open=true])")]:
                  "actionable:opacity-100 actionable:translate-y-0",
              },
            )}
            type="button"
            aria-label={$t`Play ${item.title}`}
            onclick={() => {
              const tracks = app.library.tracksFor(item.trackIds);
              if (tracks[0]) {
                app.player.play(tracks[0], tracks, {
                  source: {
                    kind: item.kind,
                    id: item.id,
                  },
                });
              }
            }}
          >
            <span {...style("icon-ui--play text-lg")}></span>
          </button>
        </div>
        <div {...style("grid h-20 w-full pt-3 content-start gap-1 text-left")}>
          <div {...style("flex min-w-0 items-start gap-1")}>
            <!-- The artwork above links to the same page, and is the one Tab stops at. -->
            <a
              {...style("w-fit max-w-full flex-1 text-left bg-transparent")}
              href={client.href(`/${item.kind}s/${encodeURIComponent(item.id)}`)}
              tabindex="-1"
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
            <button
              {...style(
                "-my-1 -mr-1.5 opacity-0 [--button-size:1.75rem] button-icon",
                "focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
                { [gridItem("or(hover,data-[menu-open=true])")]: "opacity-100" },
              )}
              type="button"
              aria-label={$t`Actions for ${item.title}`}
              aria-haspopup="menu"
              data-card-menu
              onclick={(event) => {
                const button = event.currentTarget;
                void showMenu(item, (menu) => openActionMenuFrom(menu, button));
              }}
            >
              <span {...style("icon-lucide--ellipsis text-lg")}></span>
            </button>
          </div>
          <span
            {...style("flex min-w-0 justify-between gap-3 text-xs", {
              "collection-target:": collectionTransition.for("subtitle"),
            })}
          >
            {#if item.kind !== "album"}
              <span {...style("text-muted")}>
                {$plural(item.trackCount ?? item.trackIds.length, {
                  one: "# track",
                  other: "# tracks",
                })}
              </span>
            {:else}
              {#if item.primaryArtistId}
                <a
                  {...style("truncate min-w-0 link-muted")}
                  href={client.href(`/artists/${encodeURIComponent(item.primaryArtistId)}`)}
                >
                  {item.artist}
                </a>
              {:else}
                <span {...style("truncate min-w-0 text-muted")}>
                  {item.artist}
                </span>
              {/if}
              {#if item.year}
                <span {...style("flex-none text-muted tabular-nums")}>
                  {item.year}
                </span>
              {/if}
            {/if}
          </span>
        </div>
      </article>
    {/each}
  </div>
</div>

<div
  bind:this={menuHost}
  {...style("contents")}
  ontogglecapture={(event) => {
    // A dialog the menu opened keeps its item marked, as the menu did.
    if (event.target instanceof Element && event.target.matches("[data-action-popover]")) {
      menuOpen = event.newState === "open";
    } else if (event.target instanceof HTMLDialogElement) {
      dialogOpen = event.newState === "open";
    }
  }}
>
  {#if menuTarget?.kind === "playlist"}
    <PlaylistActions
      collection={menuTarget}
      context={["grid", context].filter(Boolean).join("-")}
      contextMenu
    />
  {:else if menuTarget}
    <CollectionActions
      collection={menuTarget}
      context={["grid", context].filter(Boolean).join("-")}
      contextMenu
    />
  {/if}
</div>

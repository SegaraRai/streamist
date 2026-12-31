<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionKey, collectionPath } from "#lib/library/collection-ref.ts";
  import PlaybackToggleIcon from "#lib/playback/PlaybackToggleIcon.svelte";
  import { collectionTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import {
    arrowItem,
    arrowTarget,
    focusVirtualItem,
    focusVirtualPlace,
    isListKey,
    onListEntry,
    passToNeighbour,
    type ListEntry,
  } from "#lib/ui/arrow-focus.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import {
    actionMenuOnLongPress,
    isPointerContextMenu,
    openActionMenuAt,
    openActionMenuFrom,
    openActionMenuOnPress,
    wantsBrowserMenu,
  } from "#lib/ui/context-menu.ts";
  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";
  import { MeasuredGrid } from "#lib/ui/virtual/measured-grid.svelte.ts";

  import CollectionActions from "./CollectionActions.svelte";
  import PlaylistActions from "./PlaylistActions.svelte";

  let {
    collections: allCollections,
    kind,
    context,
    rows,
    ondraw,
  }: {
    /** Grid items; `undefined` entries are still loading. */
    collections: readonly (Collection | undefined)[];
    /** Shared item kind for loading items, used to determine placeholder shape. */
    kind?: Collection["kind"];
    context?: string;
    /** Restricts display to this many rows at the grid's current column count. */
    rows?: 1 | 2;
    /** Called with the currently rendered item range. */
    ondraw?: (start: number, end: number) => void;
  } = $props();

  const app = useApp();
  const client = app.client;

  // Shared menu instance reused across all cards, retargeted on context menu or button click.
  let menuHost = $state<HTMLElement>();
  let menuTarget = $state<Collection | null>(null);
  // Keep the card's hover state active while its menu is open, matching track rows.
  let menuOpen = $state(false);
  // Only keep the card's action buttons visible when opened from the card's menu button, not right-click.
  let menuFromButton = $state(false);
  let dialogOpen = $state(false);
  let container = $state<HTMLDivElement>();
  let visibleGrid = $state<HTMLDivElement>();

  const grid = new MeasuredGrid({
    kind: () => "collections",
    keys: () => collections.map((item, index) => item?.id ?? `waiting-${String(index)}`),
    // Always render the view-transition target card before scroll restoration completes.
    include: () =>
      collections.findIndex(
        (item) => item && app.collectionViewTransitionTarget === collectionKey(item),
      ),
  });
  const columns = $derived(grid.columns ?? 1);
  // Before column count is measured, CSS clips overflow beyond the requested row count.
  const clipped = $derived(rows !== undefined && grid.columns === null);
  const collections: readonly (Collection | undefined)[] = $derived(
    rows ? allCollections.slice(0, (grid.columns ?? MAX_COLUMNS) * rows) : allCollections,
  );
  const drawn = $derived(grid.window);
  const visible = $derived(
    collections.slice(drawn.start, drawn.end).map((item, offset) => ({
      item,
      index: drawn.start + offset,
    })),
  );

  $effect(() => {
    ondraw?.(drawn.start, drawn.end);
  });

  async function openMenu(event: MouseEvent, item: Collection) {
    if (event.defaultPrevented || !isPointerContextMenu(event) || wantsBrowserMenu(event)) {
      return;
    }
    event.preventDefault();
    // Context menu key and Shift+F10 anchor the menu to the card's menu button rather than the pointer.
    const button =
      event.button === 2
        ? null
        : (event.currentTarget as Element).querySelector<HTMLElement>("[data-card-menu]");
    await showMenu(item, button, (menu) => {
      openActionMenuAt(menu, event);
    });
  }

  /** Opens the shared action menu anchored to `button`, or delegates positioning to `open`. */
  async function showMenu(
    item: Collection,
    button: HTMLElement | null,
    open?: (menu: Element) => void,
  ) {
    menuTarget = item;
    menuFromButton = button !== null;
    await tick();
    const menu = menuHost?.querySelector("[data-action-menu]");
    if (menu && button) {
      openActionMenuFrom(menu, button);
    } else if (menu) {
      open?.(menu);
    }
  }

  function target(index: number) {
    return {
      list: container!,
      ...grid.place(index),
      measure: grid.measure,
      find: () => visibleGrid?.querySelector(`[aria-posinset="${index + 1}"]`) ?? null,
    };
  }

  /** Focuses the entry card when navigating from an adjacent list (first card, or first card of the last row from below). */
  function enter({ key, place }: ListEntry) {
    const last = collections.length - 1;
    if (!container || last < 0) {
      return;
    }
    const index =
      key === "End" ? last : key === "ArrowUp" || key === "PageUp" ? last - (last % columns) : 0;
    focusVirtualPlace(place, target(index));
  }

  function keyDown(event: KeyboardEvent) {
    const card = arrowItem(event, "article");
    if (!card || !container) {
      return;
    }
    const groupKey = event.key === "Home" || event.key === "End";
    const index = arrowTarget(event.key, Number(card.ariaPosInSet) - 1, {
      count: collections.length,
      columns,
    });
    // Home and End navigate to the ends of the enclosing list group first, falling back to this grid.
    if (groupKey && passToNeighbour(event, container, card)) {
      event.preventDefault();
    } else if (index !== undefined) {
      focusVirtualItem(event, card, target(index));
    } else if (isListKey(event.key, { columns })) {
      event.preventDefault();
      passToNeighbour(event, container, card);
    }
  }

  /** Plays the collection, or pauses or resumes it if the queue was started from it. */
  function play(item: Collection) {
    void app.player.toggleListed(
      {
        kind: item.kind,
        id: item.id,
      },
      () => app.library.tracksToPlay(item),
    );
  }

  /** Plays the collection on Shift+Enter (preventing the browser's default new-window link behavior). */
  function playByKey(event: KeyboardEvent, item: Collection) {
    if (
      event.key !== "Enter" ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    if (!event.repeat) {
      play(item);
    }
  }

  function prepareTransition(item: Collection) {
    app.collectionViewTransitionTarget = collectionKey(item);
  }

  const gridItem = style.ref("grid-item");
</script>

<div
  {@attach onListEntry(enter)}
  bind:this={container}
  {...style("relative h-(--vv-total) min-h-px [overflow-anchor:none]", {
    // Use auto height until the grid is measured so rendered cards determine container height.
    "--vv-total": drawn.totalHeight === null ? "auto" : `${drawn.totalHeight}px`,
    "--vv-offset": `${drawn.offset}px`,
  })}
  role="list"
  data-list="collections"
  onkeydown={keyDown}
>
  <div
    {@attach grid.attach}
    bind:this={visibleGrid}
    {...style(
      "grid grid-cols-[repeat(auto-fill,minmax(min(10rem,45%),1fr))] gap-x-collection-gap gap-y-6 translate-y-(--vv-offset)",
      "data-[clipped=true]:overflow-clip data-[clipped=true]:auto-rows-0 data-[clipped=true]:grid-rows-[auto] data-[clipped=true]:gap-y-0 max-split:grid-cols-2",
      rows === 2 && "data-[clipped=true]:grid-rows-[auto_auto]",
    )}
    data-clipped={clipped}
  >
    {#each visible as entry (entry.item?.id ?? `waiting-${String(entry.index)}`)}
      {#if entry.item}
        {const item = $derived(entry.item)}
        {const playback = $derived(
          app.player.stateOf({
            kind: item.kind,
            id: item.id,
          }),
        )}
        <article
          {@attach actionMenuOnLongPress((press) => {
            void showMenu(item, null, (menu) => {
              openActionMenuOnPress(menu, press);
            });
          })}
          {...style(gridItem, "relative min-w-0 [overflow-clip-margin:2rem] press-card")}
          role="listitem"
          aria-posinset={entry.index + 1}
          aria-setsize={collections.length}
          data-collection-transition-target={
            app.collectionViewTransitionTarget === collectionKey(item)
          }
          data-menu-open={(menuOpen || dialogOpen) && menuTarget?.id === item.id}
          data-button-menu={
            menuFromButton && (menuOpen || dialogOpen) && menuTarget?.id === item.id
          }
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
              href={client.href(collectionPath(item))}
              data-kind={item.kind}
              aria-label={item.title}
              aria-keyshortcuts="Shift+Enter"
              onclick={() => {
                prepareTransition(item);
              }}
              onkeydown={(event) => {
                playByKey(event, item);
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
                "absolute right-3 bottom-3 opacity-0 shadow-floating-control translate-y-2 button-playback-accent button-size-lg max-split:hidden",
                {
                  "focus-visible:": "actionable:opacity-100 actionable:translate-y-0",
                  [gridItem("or(hover,data-[button-menu=true])")]:
                    "actionable:opacity-100 actionable:translate-y-0",
                },
              )}
              type="button"
              aria-label={
                playback === "playing"
                  ? $t`Pause ${item.title}`
                  : playback === "paused"
                    ? $t`Resume ${item.title}`
                    : $t`Play ${item.title}`
              }
              onclick={() => {
                play(item);
              }}
            >
              <PlaybackToggleIcon {...style("text-lg")} playing={playback === "playing"} />
            </button>
          </div>
          <div {...style("grid w-full pt-3 content-start gap-1 text-left")}>
            <div {...style("flex min-w-0 items-start gap-1")}>
              <!-- The artwork link above navigates to the same URL and serves as the single Tab stop. -->
              <a
                {...style("w-fit max-w-full flex-1 text-left bg-transparent")}
                href={client.href(collectionPath(item))}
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
              <!-- On touch screens, long-press opens the menu; keep the button visually hidden for
                 screen readers and keyboard users to save space beside the title. -->
              <button
                {...style(
                  "-my-1 -mr-1.5 opacity-0 [--button-size:1.75rem] button-icon",
                  "focus-visible:opacity-100 hoverless:not-focus-visible:sr-only",
                  { [gridItem("or(hover,data-[button-menu=true])")]: "opacity-100" },
                )}
                type="button"
                aria-label={$t`Actions for ${item.title}`}
                aria-haspopup="menu"
                aria-expanded={menuFromButton && menuOpen && menuTarget?.id === item.id}
                data-card-menu
                onclick={(event) => {
                  void showMenu(item, event.currentTarget);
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
                  {$plural(item.creditedTrackCount ?? item.trackCount ?? item.trackIds.length, {
                    one: "# track",
                    other: "# tracks",
                  })}
                </span>
              {:else}
                <span {...style("truncate min-w-0 text-muted")}>
                  <ArtistLine
                    text={item.artist ?? ""}
                    credits={item.credits}
                    artistId={item.primaryArtistId}
                  />
                </span>
                {#if item.year}
                  <span {...style("flex-none text-muted tabular-nums")}>
                    {item.year}
                  </span>
                {/if}
              {/if}
            </span>
          </div>
        </article>
      {:else}
        <div
          role="listitem"
          aria-busy="true"
          aria-posinset={entry.index + 1}
          aria-setsize={collections.length}
        >
          <span {...style("block aspect-square bg-raised artwork-shape")} data-kind={kind}></span>
          <!-- Each skeleton bar matches the line height of the text it represents. -->
          <div {...style("grid pt-3 gap-1")}>
            <span {...style("flex h-lh items-center leading-snug")}>
              <span {...style("h-3 w-2/3 bg-raised rounded-full")}></span>
            </span>
            <span {...style("flex h-lh items-center justify-between gap-3 text-xs")}>
              <span {...style("h-2.5 w-2/5 bg-raised rounded-full")}></span>
              {#if kind === "album"}
                <span {...style("h-2.5 w-7 bg-raised rounded-full")}></span>
              {/if}
            </span>
          </div>
        </div>
      {/if}
    {/each}
  </div>
</div>

<div
  bind:this={menuHost}
  {...style("contents")}
  ontogglecapture={(event) => {
    // Keep the card highlighted while a dialog opened from its action menu remains open.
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

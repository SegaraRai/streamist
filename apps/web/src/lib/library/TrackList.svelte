<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import type { Track } from "@streamist/client";
  import type { PlaybackContext } from "@streamist/core";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { formatDuration } from "#lib/library/duration.ts";
  import { playlistDropPosition, type PlaylistDropEdge } from "#lib/library/playlist-order.ts";
  import OfflineMark from "#lib/offline/OfflineMark.svelte";
  import PlayingBars from "#lib/playback/PlayingBars.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagChips from "#lib/tags/TagChips.svelte";
  import {
    arrowItem,
    arrowTarget,
    focusVirtualItem,
    focusVirtualPlace,
    isListKey,
    placeIn,
    type Place,
  } from "#lib/ui/arrow-focus.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";
  import { tapToPlay } from "#lib/ui/row-tap.ts";
  import { virtualWindow } from "#lib/ui/virtual-list.ts";

  import TrackActions from "./TrackActions.svelte";

  const app = useApp();
  const client = app.client;

  let {
    tracks,
    queue,
    showAlbum = true,
    playlistId,
    entryIds,
    source = null,
    trackNotes,
  }: {
    tracks: Track[];
    /**
     * What plays when one of the tracks is played, when it is more than this list: the whole
     * album for the list of one of its discs.
     */
    queue?: Track[];
    /** What the tracks are, so the player can say where it plays from. */
    source?: PlaybackContext | null;
    /** Off where every track is from the album the page is about. */
    showAlbum?: boolean;
    playlistId?: string;
    /** The playlist entry of each track, in the same order; a track may appear more than once. */
    entryIds?: string[];
    /** Short note shown beside a track's artist line, such as the artist's credit role. */
    trackNotes?: ReadonlyMap<string, string>;
  } = $props();

  const rowHeight = 68;
  // An album numbers its tracks, and a playlist the places its owner gave them; elsewhere the
  // order is the app's own, and the artwork plays the track instead.
  const numbered = $derived(!showAlbum || Boolean(playlistId));
  const numberOf = (track: Track, index: number) =>
    playlistId ? index + 1 : track.trackNumber || index + 1;
  // Wide enough for the longest number, so that none wraps.
  const numberColumn = $derived(
    `max(2rem, ${String(String(playlistId ? tracks.length : Math.max(0, ...tracks.map((track) => track.trackNumber ?? 0))).length)}ch + 0.75rem)`,
  );
  let list = $state<HTMLDivElement>();
  // Until the browser measures it, a tall screen, so that the server fills any.
  let viewportHeight = $state(2160);
  let scrollTop = $state(0);
  let draggedRowId = $state<string | null>(null);
  let dropTargetId = $state<string | null>(null);
  let dropEdge = $state<PlaylistDropEdge | null>(null);
  let reorderAnnouncement = $state<MessageDescriptor | null>(null);
  const visibleWindow = $derived(
    virtualWindow(tracks.length, scrollTop, viewportHeight, rowHeight),
  );
  const visible = $derived(
    tracks.slice(visibleWindow.start, visibleWindow.end).map((track, offset) => {
      const index = visibleWindow.start + offset;
      return { track, index, rowId: entryIds?.[index] ?? track.id };
    }),
  );

  function measure() {
    if (!list) {
      return;
    }
    const bounds = list.getBoundingClientRect();
    scrollTop = Math.max(0, -bounds.top);
    viewportHeight = globalThis.innerHeight;
  }

  function target(index: number) {
    return {
      list: list!,
      offset: index * rowHeight,
      size: rowHeight,
      measure,
      find: () => list?.querySelector(`[aria-rowindex="${index + 1}"]`) ?? null,
    };
  }

  /** Focuses a row of this list for a neighbouring list; a negative index counts from the end. */
  function focusFromNeighbour(event: Event) {
    const { index, place } = (event as CustomEvent<{ index: number; place: Place }>).detail;
    const resolved = index < 0 ? tracks.length + index : index;
    if (list && resolved >= 0 && resolved < tracks.length) {
      focusVirtualPlace(place, target(resolved));
    }
  }

  /*
   * The lists of one group (the discs of an album) walk as one: a key that leads past the end of
   * one list goes on into the next, and Home and End reach the ends of the whole group.
   */
  function passToNeighbour(event: KeyboardEvent, row: HTMLElement): boolean {
    const lists = [
      ...(list?.closest("[data-track-list-group]")?.querySelectorAll("[data-track-list]") ?? []),
    ];
    const at = lists.indexOf(list!);
    if (at < 0) {
      return false;
    }
    let next: { list: Element | undefined; index: number } | undefined;
    switch (event.key) {
      case "ArrowUp":
      case "PageUp":
        next = {
          list: lists[at - 1],
          index: -1,
        };
        break;
      case "ArrowDown":
      case "PageDown":
        next = {
          list: lists[at + 1],
          index: 0,
        };
        break;
      case "Home":
        next = {
          list: lists[0],
          index: 0,
        };
        break;
      case "End":
        next = {
          list: lists.at(-1),
          index: -1,
        };
        break;
    }
    if (!next?.list || next.list === list) {
      return false;
    }
    next.list.dispatchEvent(
      new CustomEvent("trackfocus", {
        detail: {
          index: next.index,
          place: placeIn(row, event.target as Element),
        },
      }),
    );
    return true;
  }

  function keyDown(event: KeyboardEvent) {
    const row = arrowItem(event, "[role=row]");
    if (!row || !list) {
      return;
    }
    const current = Number(row.ariaRowIndex) - 1;
    const groupKey = event.key === "Home" || event.key === "End";
    const index = arrowTarget(event.key, current, {
      count: tracks.length,
      page: Math.max(1, Math.floor(viewportHeight / rowHeight) - 4),
    });
    // Home and End go to the ends of the group first, and within this list only without one.
    if (groupKey && passToNeighbour(event, row)) {
      event.preventDefault();
    } else if (index !== undefined) {
      focusVirtualItem(event, row, target(index));
    } else if (isListKey(event.key)) {
      event.preventDefault();
      passToNeighbour(event, row);
    }
  }

  onMount(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    list?.addEventListener("trackfocus", focusFromNeighbour);
    globalThis.addEventListener("scroll", measure, { passive: true });
    globalThis.addEventListener("resize", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      list?.removeEventListener("trackfocus", focusFromNeighbour);
      globalThis.removeEventListener("scroll", measure);
      globalThis.removeEventListener("resize", measure);
    };
  });

  function beginDrag(event: DragEvent, rowId: string) {
    if (!playlistId || !entryIds || !event.dataTransfer) {
      return;
    }
    draggedRowId = rowId;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", rowId);
  }

  function updateDropTarget(event: DragEvent, targetId: string) {
    if (!playlistId || !draggedRowId || draggedRowId === targetId) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    dropTargetId = targetId;
    dropEdge = event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
  }

  async function drop(event: DragEvent, targetId: string) {
    event.preventDefault();
    if (!playlistId || !entryIds || !draggedRowId || !dropEdge) {
      finishDrag();
      return;
    }
    const movedId = draggedRowId;
    const movedTrack = tracks[entryIds.indexOf(movedId)];
    const position = playlistDropPosition(movedId, targetId, dropEdge);
    finishDrag();
    if (!position || !movedTrack) {
      return;
    }
    try {
      await app.library.reorderPlaylistEntry(playlistId, movedId, position);
      reorderAnnouncement = msg`Moved ${movedTrack.title}`;
    } catch {
      reorderAnnouncement = msg`Could not reorder the playlist`;
    }
  }

  /** Alt with an arrow anywhere in a row moves its entry one place; the focus stays where it is. */
  function moveByKey(event: KeyboardEvent, rowId: string) {
    const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!playlistId || !entryIds || !direction || !event.altKey) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const movedTrack = tracks[entryIds.indexOf(rowId)];
    void app.library.movePlaylistEntry(playlistId, rowId, direction).then(
      () => {
        if (movedTrack) {
          reorderAnnouncement = msg`Moved ${movedTrack.title}`;
        }
      },
      () => {
        reorderAnnouncement = msg`Could not reorder the playlist`;
      },
    );
  }

  function finishDrag() {
    draggedRowId = null;
    dropTargetId = null;
    dropEdge = null;
  }

  const trackRow = style.ref("track-row");
</script>

{#if playlistId}
  <p id={`playlist-reorder-help-${playlistId}`} {...style("sr-only")}>
    {$t`Drag tracks to reorder them, or press Alt with the up or down arrow on a track.`}
  </p>
  <div {...style("sr-only")} aria-live="polite">
    {reorderAnnouncement ? $t(reorderAnnouncement) : ""}
  </div>
{/if}
<div
  bind:this={list}
  {...style("relative overflow-visible")}
  role="table"
  aria-rowcount={tracks.length}
  data-track-list
  onkeydown={keyDown}
>
  <div
    {...style("relative h-(--vv-total) min-h-px", {
      "--vv-total": `${tracks.length * rowHeight}px`,
    })}
  >
    {#each visible as item (item.rowId)}
      {const track = $derived(item.track)}
      {const index = $derived(item.index)}
      {const rowId = $derived(item.rowId)}
      {const playing = $derived(app.player.current?.id === track.id && app.player.playing)}
      {const playLabel = $derived(playing ? $t`Pause ${track.title}` : $t`Play ${track.title}`)}
      <div
        {@attach actionMenuOnContextMenu}
        {@attach tapToPlay(() => {
          void app.player.toggleTrack(track, queue ?? tracks, { source });
        })}
        {...style(
          trackRow,
          "absolute inset-x-0 top-0 grid h-17 px-2 grid-cols-[var(--number-column)_2.8rem_minmax(10rem,1.5fr)_minmax(8rem,1fr)_2.8rem_2.3rem] items-center gap-3 border-line border-b translate-y-(--vv-item-offset)",
          "or(hover,has-[:focus-visible]):bg-row-hover has-[[data-action-popover]:popover-open]:z-40 or(has-[[data-action-popover]:popover-open],has-[dialog[open]]):bg-row-selected data-[album=false]:grid-cols-[var(--number-column)_2.8rem_minmax(0,1fr)_2.8rem_2.3rem] data-[current=true]:text-accent-text data-[current=true]:bg-accent/10 data-[dragged=true]:opacity-40 data-[numbered=false]:grid-cols-[2.8rem_minmax(10rem,1.5fr)_minmax(8rem,1fr)_2.8rem_2.3rem] data-[reorderable=true]:grid-cols-[1.6rem_var(--number-column)_2.8rem_minmax(10rem,1.5fr)_minmax(8rem,1fr)_2.8rem_2.3rem]",
          "max-sm:grid-cols-[var(--number-column)_2.8rem_minmax(0,1fr)_2.5rem] max-sm:data-[album=false]:grid-cols-[var(--number-column)_2.8rem_minmax(0,1fr)_2.5rem] max-sm:data-[numbered=false]:grid-cols-[2.8rem_minmax(0,1fr)_2.5rem] max-sm:data-[reorderable=true]:grid-cols-[1.6rem_var(--number-column)_2.8rem_minmax(0,1fr)_2.5rem]",
          {
            "or(before,after):":
              "absolute right-2 left-2 h-0.5 bg-transparent rounded-full pointer-events-none",
            "data-[drop=before]:before:": "-top-px bg-accent",
            "data-[drop=after]:after:": "-bottom-px bg-accent",
            "--vv-item-offset": `${index * rowHeight}px`,
            "--number-column": numberColumn,
          },
        )}
        role="row"
        tabindex="-1"
        aria-rowindex={index + 1}
        data-current={app.player.current?.id === track.id}
        data-album={showAlbum}
        data-numbered={numbered}
        data-dragged={draggedRowId === rowId}
        data-drop={dropTargetId === rowId ? dropEdge : undefined}
        data-reorderable={Boolean(playlistId)}
        onkeydown={(event) => {
          moveByKey(event, rowId);
        }}
        ondragover={(event) => {
          updateDropTarget(event, rowId);
        }}
        ondrop={(event) => {
          void drop(event, rowId);
        }}
      >
        {#if playlistId}
          <button
            {...style(
              "grid h-8 w-6 flex-none place-items-center text-muted bg-transparent rounded-ui-sm touch-none",
              "actionable:active:cursor-grabbing actionable:afvh:text-ink actionable:afvh:bg-hover",
            )}
            type="button"
            draggable="true"
            aria-label={$t`Reorder ${track.title}`}
            aria-describedby={`playlist-reorder-help-${playlistId}`}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            ondragstart={(event) => {
              beginDrag(event, rowId);
            }}
            ondragend={() => {
              finishDrag();
            }}
          >
            <span {...style("icon-lucide--grip-vertical")} aria-hidden="true"></span>
          </button>
        {/if}
        {#if numbered}
          <button
            {...style(
              "grid h-8 w-full flex-none place-items-center text-muted tabular-nums bg-transparent",
            )}
            type="button"
            aria-label={playLabel}
            data-tooltip={playLabel}
            onclick={() => {
              void app.player.toggleTrack(track, queue ?? tracks, {
                source,
              });
            }}
          >
            <!-- The track that plays shows so in place of its number. -->
            {#if playing}
              <PlayingBars
                {...style("text-lg text-accent-text transition-opacity [grid-area:1/1]", {
                  [trackRow("or(focus-within,hover)")]: "opacity-0",
                })}
              />
            {:else}
              <span
                {...style("transition-opacity [grid-area:1/1]", {
                  [trackRow("or(focus-within,hover)")]: "opacity-0",
                  [trackRow("data-[current=true]")]: "text-accent-text",
                })}
              >
                {numberOf(track, index)}
              </span>
            {/if}
            <span
              {...style(
                "inline-block opacity-0 transition-opacity [grid-area:1/1]",
                playing ? "icon-ui--pause" : "icon-ui--play",
                { [trackRow("or(focus-within,hover)")]: "opacity-100" },
              )}
            ></span>
          </button>
          <Artwork
            id={track.albumId ?? track.id}
            title={track.album}
            artwork={track.artwork}
            size="row"
          />
        {:else}
          <button
            {...style("relative grid p-0 place-items-center bg-transparent rounded-artwork")}
            type="button"
            aria-label={playLabel}
            data-tooltip={playLabel}
            onclick={() => {
              void app.player.toggleTrack(track, queue ?? tracks, {
                source,
              });
            }}
          >
            <Artwork
              id={track.albumId ?? track.id}
              title={track.album}
              artwork={track.artwork}
              size="row"
            />
            <!-- Over the artwork: play on hover, and what plays now. -->
            <span
              {...style(
                "absolute inset-0 grid place-items-center text-white bg-black/50 rounded-artwork transition-opacity",
                playing ? "opacity-100" : "opacity-0",
                { [trackRow("or(focus-within,hover)")]: "opacity-100" },
              )}
              aria-hidden="true"
            >
              <span
                {...style(
                  "inline-block opacity-0 transition-opacity [grid-area:1/1]",
                  playing ? "icon-ui--pause" : "icon-ui--play",
                  { [trackRow("or(focus-within,hover)")]: "opacity-100" },
                )}
              ></span>
              {#if playing}
                <PlayingBars
                  {...style("text-lg transition-opacity [grid-area:1/1]", {
                    [trackRow("or(focus-within,hover)")]: "opacity-0",
                  })}
                />
              {/if}
            </span>
          </button>
        {/if}
        <div {...style("grid min-w-0 gap-0.5 text-left bg-transparent")}>
          <button
            {...style(
              // As wide as the title, so that the space beside it is not a play button.
              "line-clamp-2 max-w-full p-0 justify-self-start text-left text-ink leading-tight font-bold bg-transparent",
              { [trackRow("data-[current=true]")]: "text-accent-text" },
            )}
            type="button"
            tabindex="-1"
            onclick={() => {
              void app.player.toggleTrack(track, queue ?? tracks, {
                source,
              });
            }}
          >
            {track.title}
          </button>
          <div {...style("flex min-w-0 items-center gap-2")}>
            <OfflineMark trackId={track.id} />
            <span {...style("truncate text-xs text-muted")}>
              <ArtistLine
                text={track.artist}
                credits={track.credits}
                artistId={track.primaryArtistId}
              />
            </span>
            {#if trackNotes?.get(track.id)}
              <span
                {...style(
                  "truncate max-w-48 px-1.5 py-0 flex-none text-[0.68rem] text-muted bg-raised rounded-full border border-line",
                )}
              >
                {trackNotes.get(track.id)}
              </span>
            {/if}
            <TagChips tags={track.tags ?? []} compact />
          </div>
        </div>
        {#if !showAlbum}
          <!-- The page already names the album. -->
        {:else if track.albumId}
          <a
            {...style("line-clamp-2 text-xs leading-tight link-muted max-sm:hidden")}
            href={client.href(`/albums/${encodeURIComponent(track.albumId)}`)}
          >
            {track.album}
          </a>
        {:else}
          <span {...style("line-clamp-2 text-xs leading-tight link-muted max-sm:hidden")}>
            {track.album}
          </span>
        {/if}
        <span
          {...style("flex-none text-xs text-muted whitespace-nowrap tabular-nums max-sm:hidden")}
        >
          {formatDuration(track.duration)}
        </span>
        <TrackActions
          {track}
          {playlistId}
          playlistEntryId={entryIds?.[index]}
          playlistIndex={playlistId ? index : undefined}
          playlistLength={playlistId ? tracks.length : undefined}
        />
      </div>
    {/each}
  </div>
</div>

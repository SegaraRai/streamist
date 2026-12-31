<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import type { Track } from "@streamist/client";
  import type { PlaybackContext } from "@streamist/core/playback";
  import type { ListedTrack } from "@streamist/player";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import { formatDuration } from "#lib/library/duration.ts";
  import { playlistDropPosition, type PlaylistDropEdge } from "#lib/library/playlist-order.ts";
  import OfflineMark from "#lib/offline/OfflineMark.svelte";
  import PlayingBars from "#lib/playback/PlayingBars.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagChips from "#lib/tags/TagChips.svelte";
  import { effectiveTags } from "#lib/tags/track-tags.ts";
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
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";
  import { tapToPlay } from "#lib/ui/row-tap.ts";
  import { FixedRows } from "#lib/ui/virtual/fixed-rows.svelte.ts";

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
    ondraw,
  }: {
    /** Tracks in the list; `undefined` entries are still loading. */
    tracks: readonly (Track | undefined)[];
    /**
     * Full playback queue to use when playing a track from this list, if larger than `tracks`
     * (e.g. the entire album when rendering a single disc). A function is called when playback starts.
     * With "album", each track plays within its own album, for lists that only gather tracks.
     */
    queue?: readonly ListedTrack[] | (() => Promise<readonly ListedTrack[]>) | "album" | undefined;
    /** Playback context metadata identifying the source collection for the player. */
    source?: PlaybackContext | null;
    /** Set to false on album detail pages where every track belongs to the same album. */
    showAlbum?: boolean;
    playlistId?: string;
    /** Playlist entry IDs parallel to `tracks` (a track may appear multiple times in a playlist). */
    entryIds?: string[];
    /** Short note shown beside a track's artist line, such as the artist's credit role. */
    trackNotes?: ReadonlyMap<string, string>;
    /** Called with the currently rendered row range. */
    ondraw?: (start: number, end: number) => void;
  } = $props();

  // Show track/entry numbers on album and playlist pages; elsewhere use artwork as the play button.
  const numbered = $derived(!showAlbum || Boolean(playlistId));
  const numberOf = (track: Track, index: number) =>
    playlistId ? index + 1 : track.trackNumber || index + 1;
  // Size the number column to fit the widest track number without wrapping.
  const numberColumn = $derived(
    `max(2rem, ${String(String(playlistId ? tracks.length : Math.max(0, ...tracks.map((track) => track?.trackNumber ?? 0))).length)}ch + 0.75rem)`,
  );
  /** Playlist ID when drag-and-drop and keyboard reordering are enabled. */
  const reorderedId = $derived(app.canEditLibrary && entryIds ? playlistId : undefined);
  let list = $state<HTMLDivElement>();
  const rows = new FixedRows({
    count: () => tracks.length,
    rowHeight: 68,
  });
  let draggedRowId = $state<string | null>(null);
  let dropTargetId = $state<string | null>(null);
  let dropEdge = $state<PlaylistDropEdge | null>(null);
  let reorderAnnouncement = $state<MessageDescriptor | null>(null);
  const visible = $derived(
    rows.slice(tracks).map(({ item: track, index }) => ({
      track,
      index,
      rowId: entryIds?.[index] ?? track?.id ?? `waiting-${String(index)}`,
    })),
  );

  /** Plays a track within its list context, or pauses it if already playing. */
  async function toggle(track: Track) {
    if (queue === "album") {
      await app.player.toggleInAlbum(track);
      return;
    }
    const around =
      typeof queue === "function" ? queue : (queue ?? tracks.filter((each) => each !== undefined));
    // The queue is only needed to start another track.
    if (typeof around === "function" && app.player.current?.id !== track.id) {
      app.library.fetcher?.remember([track]);
      await app.player.playListed(around(), source ?? null, {
        from: track,
      });
      return;
    }
    await app.player.toggleTrack(track, typeof around === "function" ? [] : around, {
      source,
    });
  }

  $effect(() => {
    const { start, end } = rows.window;
    ondraw?.(start, end);
  });

  function target(index: number) {
    return {
      list: list!,
      offset: rows.offset(index),
      size: rows.rowHeight,
      measure: rows.measure,
      find: () => list?.querySelector(`[aria-rowindex="${index + 1}"]`) ?? null,
    };
  }

  /** Focuses the first or last row when entering from an adjacent list. */
  function enter({ key, place }: ListEntry) {
    const index = ["ArrowUp", "PageUp", "End"].includes(key) ? tracks.length - 1 : 0;
    if (list && tracks.length) {
      focusVirtualPlace(place, target(index));
    }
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
      page: Math.max(1, Math.floor(rows.viewportHeight / rows.rowHeight) - 4),
    });
    // Home and End navigate to the ends of the enclosing list group first, falling back to this list.
    if (groupKey && passToNeighbour(event, list, row)) {
      event.preventDefault();
    } else if (index !== undefined) {
      focusVirtualItem(event, row, target(index));
    } else if (isListKey(event.key)) {
      event.preventDefault();
      passToNeighbour(event, list, row);
    }
  }

  function beginDrag(event: DragEvent, rowId: string) {
    if (!reorderedId || !event.dataTransfer) {
      return;
    }
    draggedRowId = rowId;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", rowId);
  }

  function updateDropTarget(event: DragEvent, targetId: string) {
    if (!reorderedId || !draggedRowId || draggedRowId === targetId) {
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
    if (!reorderedId || !entryIds || !draggedRowId || !dropEdge) {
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
      await app.library.reorderPlaylistEntry(reorderedId, movedId, position);
      reorderAnnouncement = msg`Moved ${movedTrack.title}`;
    } catch {
      reorderAnnouncement = msg`Could not reorder the playlist`;
    }
  }

  /** Reorders a playlist entry by one position on Alt+ArrowUp/ArrowDown while preserving focus. */
  function moveByKey(event: KeyboardEvent, rowId: string) {
    const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!reorderedId || !entryIds || !direction || !event.altKey) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const movedTrack = tracks[entryIds.indexOf(rowId)];
    void app.library.movePlaylistEntry(reorderedId, rowId, direction).then(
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
  /** Shared grid column layout for track rows and placeholder rows (depends on the data attributes below). */
  const rowLayout = style(
    "absolute inset-x-0 top-0 grid h-(--vv-row-height) px-2 grid-cols-[var(--number-column)_2.8rem_minmax(10rem,1.5fr)_minmax(8rem,1fr)_2.8rem_2.3rem] items-center gap-3 border-line border-b translate-y-(--vv-item-offset)",
    "data-[album=false]:grid-cols-[var(--number-column)_2.8rem_minmax(0,1fr)_2.8rem_2.3rem] data-[numbered=false]:grid-cols-[2.8rem_minmax(10rem,1.5fr)_minmax(8rem,1fr)_2.8rem_2.3rem] data-[reorderable=true]:grid-cols-[1.6rem_var(--number-column)_2.8rem_minmax(10rem,1.5fr)_minmax(8rem,1fr)_2.8rem_2.3rem]",
    "max-split:grid-cols-[var(--number-column)_2.8rem_minmax(0,1fr)_2.5rem] max-split:data-[album=false]:grid-cols-[var(--number-column)_2.8rem_minmax(0,1fr)_2.5rem] max-split:data-[numbered=false]:grid-cols-[2.8rem_minmax(0,1fr)_2.5rem] max-split:data-[reorderable=true]:grid-cols-[1.6rem_var(--number-column)_2.8rem_minmax(0,1fr)_2.5rem]",
  );
</script>

{#if reorderedId}
  <p id={`playlist-reorder-help-${reorderedId}`} {...style("sr-only")}>
    {$t`Drag tracks to reorder them, or press Alt with the up or down arrow on a track.`}
  </p>
  <div {...style("sr-only")} aria-live="polite">
    {reorderAnnouncement ? $t(reorderAnnouncement) : ""}
  </div>
{/if}
<div
  {@attach rows.scrolledBy("page")}
  {@attach onListEntry(enter)}
  bind:this={list}
  {...style("relative overflow-visible")}
  role="table"
  aria-rowcount={tracks.length}
  data-list="tracks"
  onkeydown={keyDown}
>
  <div
    {...style("relative h-(--vv-total) min-h-px", {
      "--vv-row-height": `${rows.rowHeight}px`,
      "--vv-total": `${rows.totalHeight}px`,
    })}
  >
    {#each visible as item (item.rowId)}
      {#if item.track}
        {const track = $derived(item.track)}
        {const index = $derived(item.index)}
        {const rowId = $derived(item.rowId)}
        {const playing = $derived(app.player.current?.id === track.id && app.player.playing)}
        {const playLabel = $derived(playing ? $t`Pause ${track.title}` : $t`Play ${track.title}`)}
        <div
          {@attach actionMenuOnContextMenu}
          {@attach tapToPlay(() => {
            void toggle(track);
          })}
          {...style(
            trackRow,
            rowLayout,
            "or(hover,has-[:focus-visible],has-[[data-link-menu]]):bg-row-hover has-[[data-action-popover]:popover-open]:z-40 or(has-[[data-action-popover]:popover-open],has-[dialog[open]]):bg-row-selected data-[current=true]:text-accent-text data-[current=true]:bg-accent/10 data-[dragged=true]:opacity-40",
            "press-row track-row-menu",
            {
              "or(before,after):":
                "absolute right-2 left-2 h-0.5 bg-transparent rounded-full pointer-events-none",
              "data-[drop=before]:before:": "-top-px bg-accent",
              "data-[drop=after]:after:": "-bottom-px bg-accent",
              "--vv-item-offset": `${rows.offset(index)}px`,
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
          data-reorderable={Boolean(reorderedId)}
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
          {#if reorderedId}
            <button
              {...style(
                "grid h-8 w-6 flex-none place-items-center text-muted bg-transparent rounded-ui-sm touch-none",
                "actionable:active:cursor-grabbing actionable:afvh:text-ink actionable:afvh:bg-hover",
              )}
              type="button"
              draggable="true"
              aria-label={$t`Reorder ${track.title}`}
              aria-describedby={`playlist-reorder-help-${reorderedId}`}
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
                void toggle(track);
              }}
            >
              <!-- Show animated playing bars in place of the track number while playing. -->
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
                void toggle(track);
              }}
            >
              <Artwork
                id={track.albumId ?? track.id}
                title={track.album}
                artwork={track.artwork}
                size="row"
              />
              <!-- Artwork overlay: shows play/pause icon on hover/focus and playing bars while active. -->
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
                    {...style("text-lg text-accent-text transition-opacity [grid-area:1/1]", {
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
                // Constrain button width to the title text so empty space to the right does not trigger playback.
                "line-clamp-2 max-w-full p-0 justify-self-start text-left text-ink leading-tight font-bold bg-transparent",
                { [trackRow("data-[current=true]")]: "text-accent-text" },
              )}
              type="button"
              tabindex="-1"
              onclick={() => {
                void toggle(track);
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
              <!-- On album pages, album-level tags are already displayed once in the header. -->
              <TagChips tags={showAlbum ? effectiveTags(track) : (track.tags ?? [])} compact />
            </div>
          </div>
          {#if !showAlbum}
            <!-- Omit album column on album detail pages. -->
          {:else if track.albumId}
            <a
              {...style("line-clamp-2 text-xs leading-tight link-muted max-split:hidden")}
              {...collectionLink(client, { kind: "album", id: track.albumId })}
            >
              {track.album}
            </a>
          {:else}
            <span {...style("line-clamp-2 text-xs leading-tight link-muted max-split:hidden")}>
              {track.album}
            </span>
          {/if}
          <span
            {...style(
              "flex-none text-xs text-muted whitespace-nowrap tabular-nums max-split:hidden",
            )}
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
      {:else}
        <div
          {...style(rowLayout, {
            "--vv-item-offset": `${rows.offset(item.index)}px`,
            "--number-column": numberColumn,
          })}
          role="row"
          tabindex="-1"
          aria-rowindex={item.index + 1}
          aria-busy="true"
          data-album={showAlbum}
          data-numbered={numbered}
          data-reorderable={Boolean(reorderedId)}
        >
          {#if reorderedId}
            <span></span>
          {/if}
          {#if numbered}
            <span {...style("h-2.5 w-4 justify-self-center bg-raised rounded-full")}></span>
          {/if}
          <span {...style("size-11 bg-raised rounded-album")}></span>
          <!-- Each skeleton bar matches the line height of the text it represents. -->
          <span {...style("grid min-w-0 gap-0.5")}>
            <span {...style("flex h-lh items-center leading-tight")}>
              <span {...style("h-3 w-3/5 bg-raised rounded-full")}></span>
            </span>
            <span {...style("flex h-lh items-center text-xs")}>
              <span {...style("h-2.5 w-2/5 bg-raised rounded-full")}></span>
            </span>
          </span>
          {#if showAlbum}
            <span {...style("h-2.5 w-3/5 bg-raised rounded-full max-split:hidden")}></span>
          {/if}
          <span {...style("h-2.5 w-7 bg-raised rounded-full max-split:hidden")}></span>
          <!-- Show the menu button placeholder by default only on non-hover (touch) devices. -->
          <span
            {...style("hidden h-1 w-4 justify-self-center bg-raised rounded-full hoverless:block")}
          ></span>
        </div>
      {/if}
    {/each}
  </div>
</div>

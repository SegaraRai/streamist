<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick, type Snippet } from "svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import { scrollLock } from "#lib/shell/scroll-lock.ts";
  import { touchMove } from "#lib/shell/touch-move.ts";
  import {
    playbackArtworkTransition,
    playbackFooterTransition,
    playbackTransition,
  } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnLongPress, openActionMenuOnPress } from "#lib/ui/context-menu.ts";
  import Slider from "#lib/ui/Slider.svelte";

  import type { FullPlayerView } from "./full-player.ts";
  import FullPlayer from "./FullPlayer.svelte";
  import { SHEET_LIP, type NowPlayingSheetControl } from "./now-playing-sheet.ts";
  import PlaybackDevicePicker from "./PlaybackDevicePicker.svelte";
  import PlaybackProgress from "./PlaybackProgress.svelte";
  import PlaybackRemoteNotice from "./PlaybackRemoteNotice.svelte";
  import PlaybackSidePanel from "./PlaybackSidePanel.svelte";
  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";
  import { trackAmbienceStyle } from "./track-ambience.ts";
  import { TrackSwipe } from "./track-swipe.svelte.ts";
  import TrackSwiper from "./TrackSwiper.svelte";

  // Now Playing opens as a bottom sheet overlay above the current route so it can track drag
  // gestures in both directions while updating the URL via shallow routing.
  const SHEET_SETTLE_MS = 280;

  let {
    panelCoversPage,
    children,
  }: {
    /** Whether the playback panel lies over the page when open, rather than beside it. */
    panelCoversPage: boolean;
    /** Content rendered below the player bar on mobile (e.g. bottom nav); swiping up from it also opens Now Playing. */
    children?: Snippet;
  } = $props();

  const app = useApp();
  const client = app.client;
  const playback = app.player.presentation;

  const swipe = new TrackSwipe(app.player);

  let pull: {
    startX: number;
    startY: number;
    /** Initial Y offset for the sheet, aligning its top lip with the top of the player bar. */
    top: number;
    locked: "up" | "other" | null;
    samples: {
      y: number;
      time: number;
    }[];
  } | null = null;

  /** Vertical translation of the sheet in pixels during drag/settle animations, or null at rest. */
  let sheetOffset = $state<number | null>(null);
  let sheetSettling = $state(false);
  let sheetElement = $state<HTMLElement>();
  let barElement = $state<HTMLElement>();
  let menuHost = $state<HTMLElement>();
  // True while waiting for `history.back()` to clear the shallow-routed sheet state.
  let sheetClosing = $state(false);
  /** Initial tab/section shown when the sheet opens. */
  let sheetView = $state<FullPlayerView>("artwork");

  const sheetOpen = $derived(Boolean(page.state.nowPlayingSheet));
  const sheetVisible = $derived(sheetOffset !== null || (sheetOpen && !sheetClosing));

  $effect(() => {
    if (!sheetOpen) {
      sheetClosing = false;
      sheetView = "artwork";
    }
  });

  const sheetControl: NowPlayingSheetControl = {
    drag(offset) {
      if (!sheetSettling) {
        sheetOffset = offset;
      }
    },
    release(close) {
      void settleSheet(close ? "closed" : "open");
    },
    close() {
      void settleSheet("closed");
    },
  };

  function adjustVolumeWithWheel(event: WheelEvent) {
    event.preventDefault();
    const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    const pixels =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? rawDelta * 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? rawDelta * 100
          : rawDelta;
    playback.setVolume(Math.min(1, Math.max(0, playback.volume - pixels / 2_000)));
  }

  function openFullPlayer(view: FullPlayerView = "artwork") {
    if (sheetSettling) {
      return;
    }
    sheetView = view;
    sheetOffset = innerHeight + SHEET_LIP;
    // Force layout at the off-screen start offset before animating to 0 so the transition runs.
    void tick().then(() => {
      sheetElement?.getBoundingClientRect();
      void settleSheet("open");
    });
  }

  $effect(() => {
    app.player.ui.openFullPlayer = openFullPlayer;
    return () => {
      app.player.ui.openFullPlayer = null;
    };
  });

  function resetOpenSwipe() {
    pull = null;
    if (sheetOffset !== null && !sheetSettling) {
      void settleSheet("closed");
    }
  }

  function beginOpenSwipe(event: TouchEvent) {
    if (event.touches.length !== 1 || sheetSettling || !barElement) {
      pull = null;
      return;
    }
    const touch = event.touches[0]!;
    pull = {
      startX: touch.clientX,
      startY: touch.clientY,
      top: barElement.getBoundingClientRect().top + SHEET_LIP,
      locked: null,
      samples: [
        {
          y: touch.clientY,
          time: event.timeStamp,
        },
      ],
    };
  }

  function trackOpenSwipe(event: TouchEvent) {
    if (!pull || event.touches.length !== 1) {
      return;
    }
    const touch = event.touches[0]!;
    const deltaX = touch.clientX - pull.startX;
    const deltaY = touch.clientY - pull.startY;
    if (!pull.locked && Math.max(Math.abs(deltaX), Math.abs(deltaY)) > 8) {
      pull.locked = deltaY < 0 && Math.abs(deltaY) > Math.abs(deltaX) ? "up" : "other";
    }
    if (pull.locked !== "up") {
      return;
    }
    event.preventDefault();
    pull.samples = [
      ...pull.samples,
      {
        y: touch.clientY,
        time: event.timeStamp,
      },
    ].filter((sample) => event.timeStamp - sample.time < 100);
    sheetOffset = Math.max(0, Math.min(pull.top, pull.top + deltaY));
  }

  function finishOpenSwipe(event: TouchEvent) {
    const current = pull;
    pull = null;
    if (!current || current.locked !== "up" || sheetOffset === null) {
      return;
    }
    const first = current.samples[0]!;
    const last = current.samples.at(-1) ?? first;
    const velocity = (last.y - first.y) / Math.max(1, last.time - first.time);
    const travelled = 1 - sheetOffset / Math.max(1, current.top);
    // Open on a fast upward flick or a drag past 25% of the travel distance.
    const open = velocity < -0.4 || (velocity < 0.3 && travelled > 0.25);
    event.preventDefault();
    void settleSheet(open ? "open" : "closed");
  }

  async function settleSheet(target: "open" | "closed") {
    sheetSettling = true;
    sheetOffset = target === "open" ? 0 : innerHeight + SHEET_LIP;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      await new Promise((resolve) => setTimeout(resolve, SHEET_SETTLE_MS));
    }
    if (target === "open" && !sheetOpen) {
      app.player.ui.returnUrl = `${location.pathname}${location.search}${location.hash}`;
      await goto(client.href("/now-playing"), {
        state: {
          nowPlayingSheet: true,
        },
        shallow: true,
      });
    } else if (target === "closed" && sheetOpen) {
      sheetClosing = true;
      history.back();
    }
    // Wait a tick for history state to update before clearing sheetOffset so the sheet does not flicker.
    await tick();
    sheetOffset = null;
    sheetSettling = false;
  }

  const playerBar = style.ref("player");
</script>

<PlaybackSidePanel coversPage={panelCoversPage} />

{#if sheetVisible}
  <div
    bind:this={sheetElement}
    {@attach scrollLock(sheetOpen)}
    {...style(
      "fixed inset-0 z-90 will-change-transform translate-y-(--sheet-offset)",
      !sheetOpen && "pointer-events-none",
      sheetSettling &&
        "transition-transform duration-280 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
      {
        "--sheet-lip": `${SHEET_LIP}px`,
        "--sheet-offset": `${sheetOffset ?? 0}px`,
      },
    )}
    data-bottom-sheet
    data-sideways-swipe
  >
    <FullPlayer initialView={sheetView} preview={!sheetOpen} sheet={sheetControl} />
  </div>
{/if}

<!-- Outside the element below, so that a swipe in a dialog of the menu does not open the full player. -->
{#if playback.current}
  <div bind:this={menuHost} {...style("absolute")}>
    <TrackActions track={playback.current} context="player-bar" contextMenu />
  </div>
{/if}

<div
  {@attach touchMove(trackOpenSwipe)}
  {...style("contents")}
  ontouchstart={beginOpenSwipe}
  ontouchend={finishOpenSwipe}
  ontouchcancel={resetOpenSwipe}
>
  {#if playback.current}
    <footer
      bind:this={barElement}
      {@attach swipe.gesture}
      {...style(
        playerBar,
        playerBar.asContainer("inline-size"),
        "fixed right-0 bottom-(--player-bottom-offset,0) left-0 z-70 grid px-3 py-1.5 grid-cols-[1fr_minmax(20rem,1.4fr)_1fr] items-center gap-5 border-line border-t player-bar ambient-player shell:backdrop-blur-2xl",
        "max-shell:grid-cols-[minmax(0,1fr)_auto] max-shell:gap-2",
        { "playback-player:": playbackTransition.for("surface") },
        style.forward({
          style: trackAmbienceStyle(playback.current, swipe.toward),
        }),
      )}
      data-sideways-swipe
      data-following={swipe.following}
    >
      <span
        {...style(
          "absolute top-1 left-1/2 hidden h-0.5 w-8 bg-muted/50 rounded-full -translate-x-1/2 pointer-events-none touch:max-shell:block",
        )}
        aria-hidden="true"
      ></span>
      <!-- Clicking the track area navigates to its album; artist links override to their artist pages.
           A narrow bar has no room for the buttons that open the full player, so there the whole
           area opens it instead. Swiping up opens it too, and a long press opens the track's menu. -->
      <div
        {@attach actionMenuOnLongPress((press) => {
          const menu = menuHost?.querySelector("[data-action-menu]");
          if (menu) {
            openActionMenuOnPress(menu, press);
          }
        })}
        {...style("flex min-w-0 items-center gap-3 press-card")}
      >
        <TrackSwiper {...style("flex-1")} {swipe} track={playback.current}>
          {#snippet pane(track, current)}
            <div {...style("relative flex min-w-0 items-center gap-3")}>
              {#if track.albumId}
                <a
                  {...style(
                    "absolute inset-0 rounded-ui-sm focus-visible:-outline-offset-2 max-shell:hidden",
                  )}
                  {...collectionLink(client, { kind: "album", id: track.albumId })}
                  aria-label={$t`Open ${track.album}`}
                ></a>
              {/if}
              <button
                {...style(
                  "absolute inset-0 bg-transparent rounded-ui-sm focus-visible:-outline-offset-2 shell:hidden",
                )}
                type="button"
                aria-label={$t`Open full player`}
                data-tooltip=""
                onclick={() => {
                  openFullPlayer();
                }}
              ></button>
              <span
                {...style(
                  "flex-none pointer-events-none",
                  { [playerBar.at("width < 23.8125rem")]: "hidden" },
                  current && { "playback-player:": playbackArtworkTransition.for("artwork") },
                )}
              >
                <Artwork
                  id={track.albumId ?? track.id}
                  title={track.album}
                  artwork={track.artwork}
                  size="player"
                />
              </span>
              <div {...style("relative grid min-w-0 gap-1 pointer-events-none")}>
                <!-- Clamp title to 1 line when a remote playback notice is shown so the bar stays within 3 lines. -->
                <strong
                  {...style(
                    "leading-tight",
                    app.player.hub.target === "local" ? "line-clamp-2" : "line-clamp-1",
                    current && { "playback-player:": playbackTransition.for("text-title") },
                  )}
                >
                  {track.title}
                </strong>
                <!-- Offset padding prevents overflow-hidden truncation from clipping the artist link's focus ring. -->
                <span
                  {...style(
                    "truncate -m-0.5 p-0.5 text-xs text-muted",
                    current && { "playback-player:": playbackTransition.for("text-artist") },
                  )}
                >
                  <span {...style("max-shell:hidden")}>
                    <ArtistLine
                      {...style("pointer-events-auto")}
                      text={track.artist}
                      credits={track.credits}
                      artistId={track.primaryArtistId}
                    />
                  </span>
                  <span {...style("shell:hidden")}>{track.artist}</span>
                </span>
                {#if current}
                  <span
                    {...style("absolute truncate text-xs text-muted", {
                      "playback-player:": playbackTransition.for("text-album"),
                    })}
                  >
                    <!-- Intentionally empty. Only for view transition. -->
                  </span>
                {/if}
                <PlaybackRemoteNotice
                  {...style(
                    "shell:pointer-events-auto",
                    current && { "playback-player:": playbackTransition.for("remote-notice") },
                  )}
                />
              </div>
            </div>
          {/snippet}
        </TrackSwiper>
      </div>
      <div {...style("grid gap-1 max-shell:flex max-shell:justify-end")}>
        <!-- On touch screens the hit area of the seek bar reaches under these buttons, which come first. -->
        <div
          {...style(
            "relative z-1 flex items-center justify-center gap-3",
            playbackTransition.for("controls"),
          )}
        >
          <button
            {...style(
              "button-icon aria-pressed:text-accent-text max-split:hidden",
              playbackTransition.for("controls-shuffle"),
            )}
            type="button"
            aria-pressed={playback.shuffle}
            aria-label={playback.shuffle ? $t`Disable shuffle` : $t`Enable shuffle`}
            onclick={() => {
              playback.toggleShuffle();
            }}
          >
            <span {...style("icon-ui--shuffle")}></span>
          </button>
          <button
            {...style("button-icon", playbackTransition.for("controls-previous"))}
            type="button"
            aria-label={$t`Previous`}
            onclick={() => {
              playback.playPrevious();
            }}
          >
            <span {...style("icon-ui--previous text-xl")}></span>
          </button>
          <button
            {...style(
              "button-playback button-size-sm",
              playbackTransition.for("controls-play-pause"),
            )}
            type="button"
            aria-label={playback.playing ? $t`Pause` : $t`Play`}
            onclick={() => {
              playback.toggle();
            }}
          >
            <PlaybackToggleIcon {...style("size-5")} playing={playback.playing} />
          </button>
          <button
            {...style("button-icon", playbackTransition.for("controls-next"))}
            type="button"
            aria-label={$t`Next`}
            onclick={() => {
              playback.playNext();
            }}
          >
            <span {...style("icon-ui--next text-xl")}></span>
          </button>
          <button
            {...style(
              "button-icon aria-pressed:text-accent-text max-split:hidden",
              playbackTransition.for("controls-repeat"),
            )}
            type="button"
            aria-pressed={playback.repeat !== "off"}
            aria-label={
              playback.repeat === "off"
                ? $t`Repeat off`
                : playback.repeat === "one"
                  ? $t`Repeat one track`
                  : $t`Repeat all tracks`
            }
            onclick={() => {
              playback.cycleRepeat();
            }}
          >
            <span
              {...style(playback.repeat === "one" ? "icon-ui--repeat-one" : "icon-ui--repeat")}
            ></span>
          </button>
        </div>
        <PlaybackProgress
          {...style("max-shell:hidden")}
          value={playback.positionSeconds}
          duration={playback.durationSeconds}
          transition="player"
          layout="inline"
          onseek={(value) => {
            playback.seek(value);
          }}
        />
      </div>
      <div
        {...style(
          "flex items-center justify-end gap-1.5 text-muted max-shell:hidden",
          playbackFooterTransition.for("extra"),
        )}
      >
        <button
          {...style("button-icon")}
          type="button"
          aria-label={$t`Lyrics`}
          disabled={!playback.lyrics}
          onclick={() => {
            openFullPlayer("lyrics");
          }}
        >
          <span {...style("icon-lucide--mic-vocal text-xl")}></span>
        </button>
        <button
          {...style("button-icon aria-expanded:text-accent-text")}
          type="button"
          aria-label={$t`Now Playing`}
          aria-expanded={
            playback.mode === "desktop-panel" && app.player.ui.panelView === "now-playing"
          }
          onclick={() => {
            app.player.ui.togglePanel("now-playing");
          }}
        >
          <span {...style("icon-lucide--panel-right-open text-xl")}></span>
        </button>
        <button
          {...style("button-icon aria-expanded:text-accent-text")}
          type="button"
          aria-label={$t`Queue`}
          aria-expanded={
            playback.mode === "desktop-panel" && app.player.ui.panelView !== "now-playing"
          }
          onclick={() => {
            app.player.ui.togglePanel("queue");
          }}
        >
          <span {...style("icon-lucide--list-music text-xl")}></span>
        </button>
        <PlaybackDevicePicker placement="above" />
        <div
          {...style("flex min-w-0 items-center gap-1.5")}
          onwheel={(event) => {
            adjustVolumeWithWheel(event);
          }}
        >
          <button
            {...style("flex-none button-icon")}
            type="button"
            aria-label={playback.volume === 0 ? $t`Unmute` : $t`Mute`}
            aria-pressed={playback.volume === 0}
            onclick={() => {
              app.player.toggleMute();
            }}
          >
            <span
              {...style(
                "text-xl",
                playback.volume === 0
                  ? "icon-ui--volume-mute"
                  : playback.volume < 0.5
                    ? "icon-ui--volume-low"
                    : "icon-ui--volume-high",
              )}
            ></span>
          </button>
          <Slider
            {...style("w-24 flex-none")}
            label={$t`Volume`}
            value={playback.volume}
            max={1}
            step={0.01}
            valueText={`${Math.round(playback.volume * 100)}%`}
            oninput={(value) => {
              playback.setVolume(value);
            }}
            onchange={(value) => {
              playback.setVolume(value);
            }}
          />
        </div>
      </div>
    </footer>
  {/if}
  {@render children?.()}
</div>

<script lang="ts">
  import { goto } from "$app/navigation";
  import { writesWithoutSpaces } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import { isVerticalSwipe } from "#lib/shell/swipe.ts";
  import { touchMove } from "#lib/shell/touch-move.ts";
  import { playbackArtworkTransition, playbackTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { nowPlayingTitleStyle } from "#lib/theme/text-fit.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { isolateFocus } from "#lib/ui/focus-isolation.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import { WIDE_PLAYER_QUERY, type FullPlayerView } from "./full-player.ts";
  import FullPlayerShowcase from "./FullPlayerShowcase.svelte";
  import Lyrics from "./Lyrics.svelte";
  import LyricsSyncButton from "./LyricsSyncButton.svelte";
  import type { NowPlayingSheetControl } from "./now-playing-sheet.ts";
  import NowPlayingDetails from "./NowPlayingDetails.svelte";
  import NowPlayingMini from "./NowPlayingMini.svelte";
  import { runPlaybackViewTransition } from "./playback-view-transition.ts";
  import PlaybackDevicePicker from "./PlaybackDevicePicker.svelte";
  import PlaybackProgress from "./PlaybackProgress.svelte";
  import PlaybackQueue from "./PlaybackQueue.svelte";
  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";
  import { trackAmbienceStyle } from "./track-ambience.ts";
  import { TrackSwipe } from "./track-swipe.svelte.ts";
  import TrackSwiper from "./TrackSwiper.svelte";

  const SWIPE_THRESHOLD = 72;

  let {
    initialView = "artwork",
    preview = false,
    sheet,
  }: {
    /** Initial section displayed when the full player opens. */
    initialView?: FullPlayerView;
    /** True while rendered as a non-interactive preview during the swipe-up gesture. */
    preview?: boolean;
    /** Provided when rendered as a bottom sheet overlay that can be dismissed by swiping down. */
    sheet?: NowPlayingSheetControl;
  } = $props();

  const app = useApp();
  const client = app.client;
  const playback = app.player.presentation;

  const swipe = new TrackSwipe(app.player);

  let previousMode = playback.mode;
  let swipeStartX: number | null = null;
  let swipeStartY: number | null = null;
  let swipeLastX: number | null = null;
  let swipeLastY: number | null = null;
  let sheetPull: { y: number; time: number }[] | null = null;

  const wide = new MediaQuery(WIDE_PLAYER_QUERY, app.wideScreen);

  let scroller = $state<HTMLElement>();
  let activePage = $state(0);
  let lyricsDetached = $state(false);
  let showcaseView = $state(untrack(() => initialView));
  let detailView = $state<"lyrics" | "credits" | "file">("lyrics");

  // Select showcase layout by viewport width alone so wide sheets never flash the narrow layout.
  const showcase = $derived(wide.current);
  const pages = $derived([
    { id: "now-playing", label: $t`Now Playing` },
    { id: "lyrics", label: $t`Lyrics and details` },
    { id: "queue", label: $t`Queue` },
  ] as const);
  const options = $derived([
    { id: "lyrics", label: $t`Lyrics` },
    { id: "credits", label: $t`Credits` },
    { id: "file", label: $t`File` },
  ] as const);
  // Determine close button orientation: a sheet always slides down, whereas a standalone route
  // returns to the desktop sidebar if opened from there.
  const returnToSidebar = $derived(
    !sheet && previousMode === "desktop-panel" && app.player.ui.panelView === "now-playing",
  );

  function pageElements() {
    return scroller ? [...scroller.querySelectorAll<HTMLElement>("[data-page]")] : [];
  }

  function showPage(index: number, behavior: ScrollBehavior = "smooth") {
    const page = pageElements()[index];
    if (page) {
      scroller?.scrollTo({
        top: page.offsetTop,
        behavior,
      });
    }
  }

  function updateActivePage() {
    if (!scroller?.clientHeight) {
      return;
    }
    // The lyrics section has variable height, so find the active page by comparing offsetTop.
    const middle = scroller.scrollTop + scroller.clientHeight / 2;
    activePage = Math.max(
      0,
      pageElements().findLastIndex((page) => page.offsetTop <= middle),
    );
  }

  async function dismiss() {
    if (sheet) {
      sheet.close();
      return;
    }
    app.player.ui.viewTransitionTarget = returnToSidebar ? "sidebar" : "player";
    await tick();
    const returnUrl = app.player.ui.returnUrl ?? client.href("/");
    await runPlaybackViewTransition(() =>
      goto(returnUrl, {
        replace: true,
      }),
    );
    app.player.ui.viewTransitionTarget = null;
    app.player.ui.returnUrl = null;
  }

  $effect(() => {
    if (preview) {
      return;
    }
    app.player.ui.dismissFullPlayer = () => {
      void dismiss();
    };
    return () => {
      app.player.ui.dismissFullPlayer = null;
    };
  });

  function toggleLyrics() {
    if (showcase) {
      showcaseView = showcaseView === "lyrics" ? "artwork" : "lyrics";
    } else if (activePage === 1 && detailView === "lyrics") {
      showPage(0);
    } else {
      detailView = "lyrics";
      showPage(1);
    }
  }

  $effect(() => {
    if (preview) {
      return;
    }
    app.player.ui.toggleFullPlayerLyrics = toggleLyrics;
    return () => {
      app.player.ui.toggleFullPlayerLyrics = null;
    };
  });

  function resetDismissSwipe() {
    swipeStartX = null;
    swipeStartY = null;
    swipeLastX = null;
    swipeLastY = null;
    if (sheetPull) {
      sheetPull = null;
      sheet?.release(false);
    }
  }

  function beginDismissSwipe(event: TouchEvent) {
    const scrollElement = event.currentTarget as HTMLElement;
    const onBand = (event.target as Element).closest("[data-dismiss-band]") !== null;
    if (event.touches.length !== 1 || (scrollElement.scrollTop > 1 && !onBand)) {
      resetDismissSwipe();
      return;
    }
    const touch = event.touches[0]!;
    swipeStartX = swipeLastX = touch.clientX;
    swipeStartY = swipeLastY = touch.clientY;
  }

  function trackDismissSwipe(event: TouchEvent) {
    if (swipeStartX === null || swipeStartY === null || event.touches.length !== 1) {
      return;
    }
    const touch = event.touches[0]!;
    swipeLastX = touch.clientX;
    swipeLastY = touch.clientY;
    const deltaX = swipeLastX - swipeStartX;
    const deltaY = swipeLastY - swipeStartY;
    if (!sheetPull && deltaY > 8 && Math.abs(deltaY) > Math.abs(deltaX)) {
      sheetPull = sheet ? [] : null;
      event.preventDefault();
    }
    if (sheet && sheetPull) {
      event.preventDefault();
      sheetPull = [
        ...sheetPull,
        {
          y: touch.clientY,
          time: event.timeStamp,
        },
      ].filter((sample) => event.timeStamp - sample.time < 100);
      sheet.drag(Math.max(0, deltaY));
    }
  }

  function finishDismissSwipe(event: TouchEvent) {
    const [touch] = event.changedTouches;
    if (touch && event.changedTouches.length === 1) {
      swipeLastX = touch.clientX;
      swipeLastY = touch.clientY;
    }
    if (
      swipeStartX !== null &&
      swipeStartY !== null &&
      swipeLastX !== null &&
      swipeLastY !== null
    ) {
      if (sheet && sheetPull) {
        const first = sheetPull[0];
        const last = sheetPull.at(-1) ?? first;
        const velocity =
          first && last ? (last.y - first.y) / Math.max(1, last.time - first.time) : 0;
        const travelled = (swipeLastY - swipeStartY) / innerHeight;
        sheetPull = null;
        // Dismiss on a fast downward flick or a drag past 25% of the viewport height.
        sheet.release(velocity > 0.4 || (velocity > -0.3 && travelled > 0.25));
      } else if (
        isVerticalSwipe(swipeStartX, swipeStartY, swipeLastX, swipeLastY, "down", SWIPE_THRESHOLD)
      ) {
        void dismiss();
      }
    }
    resetDismissSwipe();
  }

  onMount(() => {
    if (initialView === "lyrics") {
      showPage(1, "instant");
    }
    requestAnimationFrame(updateActivePage);
  });

  // As a standalone route, switch playback presentation mode to "expanded". As a sheet overlay,
  // leave the underlying bar and sidebar intact so they remain visible during swipe-down dismissal.
  $effect(() => {
    if (preview || sheet) {
      return;
    }
    const before = untrack(() => {
      const current = playback.mode;
      previousMode = current;
      playback.transition({
        type: "show",
        mode: "expanded",
      });
      return current;
    });
    return () => {
      untrack(() => {
        playback.transition({
          type: "show",
          mode: before,
        });
      });
    };
  });

  // Container query reference used to size the title in container units (see text-fit.ts).
  const titleBox = style.ref("title");
</script>

<svelte:window
  onkeydown={(event) => {
    // Let Escape close any open popover or modal dialog first.
    if (
      event.key === "Escape" &&
      !preview &&
      !document.querySelector(':popover-open:not([popover="manual"]), dialog[open]')
    ) {
      void dismiss();
    }
  }}
/>

{#if showcase}
  <FullPlayerShowcase
    bind:view={showcaseView}
    {preview}
    {returnToSidebar}
    ondismiss={() => {
      void dismiss();
    }}
  />
{:else}
  <!-- Apply the sheet lip on a wrapper outside the scroll container: Chromium on Android includes
       a scroller's own border in scroll-snap offsets, which would shift the first page down by 16px. -->
  <div
    {...style(
      "bg-canvas now-playing-lip ambient-stage",
      !preview && playbackTransition.for("surface"),
      style.forward({
        style: playback.current && trackAmbienceStyle(playback.current, swipe.toward),
      }),
    )}
    data-following={swipe.following}
  >
    <article
      bind:this={scroller}
      {@attach isolateFocus(!preview)}
      {@attach scrollbar()}
      {@attach touchMove(trackDismissSwipe)}
      {...style(
        "absolute inset-0 overflow-x-hidden overflow-y-auto snap-y snap-mandatory scroll-smooth now-playing-safe",
        // Lock vertical scrolling while a horizontal cover swipe is active.
        "data-[following=true]:overflow-y-hidden",
      )}
      inert={preview}
      tabindex="-1"
      role={preview ? undefined : "dialog"}
      aria-label={$t`Now Playing`}
      aria-modal={preview ? undefined : "true"}
      aria-hidden={preview || undefined}
      data-following={swipe.following}
      ontouchstart={beginDismissSwipe}
      ontouchend={finishDismissSwipe}
      ontouchcancel={resetDismissSwipe}
      onscroll={updateActivePage}
    >
      <!-- Swiping down on the top action band dismisses the sheet from any page; elsewhere, only
           the top page supports swipe-down dismissal so lower pages can scroll back up normally. -->
      <div
        {...style(
          "fixed inset-x-0 top-0 z-10 flex items-start justify-between now-playing-actions title-bar:items-center",
        )}
        data-dismiss-band
        data-title-bar-content
      >
        <button
          {...style(
            "text-inherit button-icon-shape button-size-lg title-bar-fade actionable:ah:bg-hover",
          )}
          type="button"
          aria-label={$t`Close Now Playing`}
          onclick={() => {
            void dismiss();
          }}
        >
          <span
            {...style(
              "icon-lucide--chevron-down text-2xl transition-transform data-[return-to-sidebar=true]:-rotate-90",
            )}
            data-return-to-sidebar={returnToSidebar}
          ></span>
        </button>

        {#if playback.current}
          <div {...style("flex items-center gap-1 pointer-events-auto title-bar-fade")}>
            <!-- The device name needs a background of its own to stay readable over the lyrics. -->
            <PlaybackDevicePicker
              id="mobile-playback-devices"
              named
              triggerStyle={style(
                app.player.hub.target !== "local" && "bg-surface/80 backdrop-blur-xl",
              )}
            />
            <TrackActions
              track={playback.current}
              defaultMenu
              context="full-player"
              triggerStyle={style("text-inherit")}
            />
          </div>
        {/if}
      </div>

      {#if playback.current}
        <nav
          {...style(
            "fixed top-1/2 right-[max(0.25rem,var(--safe-area-right))] z-10 flex flex-col gap-1 -translate-y-1/2",
          )}
          aria-label={$t`Now Playing pages`}
        >
          {#each pages as page, index (page.id)}
            <button
              {...style(
                "grid h-7 w-6 place-items-center rounded-full",
                "after:block after:size-1 after:bg-current after:rounded-full after:opacity-35 after:transition-all",
                "aria-current:after:h-3.5 aria-current:after:opacity-100",
              )}
              type="button"
              aria-label={page.label}
              aria-current={activePage === index ? "true" : undefined}
              data-tooltip={page.label}
              onclick={() => {
                showPage(index);
              }}
            ></button>
          {/each}
        </nav>
        <div
          {...style(
            "flex mx-auto max-w-player flex-col items-center justify-center snap-start snap-always now-playing-section",
          )}
          id="now-playing"
          data-page
          data-playback-transition-active={activePage === 0}
        >
          <!-- Attach horizontal track-swipe gesture only to the artwork/metadata area so playback controls remain tappable. -->
          <div {@attach swipe.gesture} {...style("w-full touch-pan-y")}>
            <TrackSwiper {...style("w-full")} {swipe} track={playback.current} wide>
              {#snippet pane(track, current)}
                <div {...style("flex min-w-0 flex-col items-center")}>
                  <a
                    {...style(
                      "block overflow-hidden w-fit max-w-full flex-none rounded-artwork shadow-(shadow:--shadow-artwork-stage) transition-transform",
                      "motion-reduce:transition-none actionable:ah:scale-[1.01]",
                      current && { "playback-active:": playbackArtworkTransition.for("artwork") },
                    )}
                    {...
                      track.albumId
                        ? collectionLink(client, { kind: "album", id: track.albumId })
                        : { href: client.href("/albums") }
                    }
                    aria-label={track.album}
                  >
                    <Artwork
                      id={track.albumId ?? track.id}
                      title={track.album}
                      artwork={track.artwork}
                      size="stage"
                    />
                  </a>

                  <div
                    {...style(
                      titleBox,
                      titleBox.asContainer("inline-size"),
                      "mt-7 w-full min-w-0 text-center select-text max-split:short:mt-3",
                    )}
                  >
                    <!-- Reserve two lines for the title so short titles do not shift elements below. -->
                    <div {...style("flex items-end justify-center now-playing-title-slot")}>
                      <h1
                        {...style(
                          "line-clamp-2 mx-auto max-w-[24ch] text-[clamp(var(--now-playing-title-min),var(--now-playing-title-fluid),var(--now-playing-title-max))]/tight font-bold tracking-tight phrase-wrap",
                          !writesWithoutSpaces(track.title) && "text-balance",
                          style.forward({ style: nowPlayingTitleStyle(track.title) }),
                        )}
                      >
                        <span
                          {...style(
                            current && { "playback-active:": playbackTransition.for("text-title") },
                          )}
                          lang={track.lang}
                        >
                          {track.title}
                        </span>
                      </h1>
                    </div>
                    <p {...style("truncate mt-2 text-lg text-muted")}>
                      <span
                        {...style(
                          current && { "playback-active:": playbackTransition.for("text-artist") },
                        )}
                      >
                        <ArtistLine
                          text={track.artist}
                          credits={track.credits}
                          artistId={track.primaryArtistId}
                        />
                      </span>
                    </p>
                    {#if track.albumId}
                      <a
                        {...style("block truncate mt-1 text-sm link-muted")}
                        {...collectionLink(client, { kind: "album", id: track.albumId })}
                      >
                        <span
                          {...style(
                            current && { "playback-active:": playbackTransition.for("text-album") },
                          )}
                        >
                          {track.album}
                        </span>
                      </a>
                    {:else}
                      <span {...style("truncate mt-1 text-sm text-muted")}>
                        <span
                          {...style(
                            current && { "playback-active:": playbackTransition.for("text-album") },
                          )}
                        >
                          {track.album}
                        </span>
                      </span>
                    {/if}
                  </div>
                </div>
              {/snippet}
            </TrackSwiper>
          </div>

          <PlaybackProgress
            {...style("mt-8 w-full max-w-player-progress max-split:short:mt-3")}
            value={playback.positionSeconds}
            duration={playback.durationSeconds}
            transition="active"
            onseek={(value) => {
              playback.seek(value);
            }}
          />

          <section
            {...style(
              "flex mt-4 w-full max-w-player-controls items-center justify-between max-split:short:mt-1",
              {
                "playback-active:": playbackTransition.for("controls"),
              },
            )}
            aria-label={$t`Playback controls`}
          >
            <button
              {...style("button-icon button-size-lg aria-pressed:text-accent-text", {
                "playback-active:": playbackTransition.for("controls-shuffle"),
              })}
              type="button"
              aria-pressed={playback.shuffle}
              aria-label={playback.shuffle ? $t`Disable shuffle` : $t`Enable shuffle`}
              onclick={() => {
                playback.toggleShuffle();
              }}
            >
              <span {...style("icon-ui--shuffle text-xl")}></span>
            </button>
            <button
              {...style(
                "text-inherit bg-transparent button-icon-shape button-size-xl actionable:ah:bg-hover",
                { "playback-active:": playbackTransition.for("controls-previous") },
              )}
              type="button"
              aria-label={$t`Previous`}
              onclick={() => {
                playback.playPrevious();
              }}
            >
              <span {...style("icon-ui--previous text-2xl")}></span>
            </button>
            <button
              {...style("button-playback button-size-2xl", {
                "playback-active:": playbackTransition.for("controls-play-pause"),
              })}
              type="button"
              aria-label={playback.playing ? $t`Pause` : $t`Play`}
              onclick={() => {
                playback.toggle();
              }}
            >
              <PlaybackToggleIcon {...style("size-8")} playing={playback.playing} />
            </button>
            <button
              {...style(
                "text-inherit bg-transparent button-icon-shape button-size-xl actionable:ah:bg-hover",
                { "playback-active:": playbackTransition.for("controls-next") },
              )}
              type="button"
              aria-label={$t`Next`}
              onclick={() => {
                playback.playNext();
              }}
            >
              <span {...style("icon-ui--next text-2xl")}></span>
            </button>
            <button
              {...style("button-icon button-size-lg aria-pressed:text-accent-text", {
                "playback-active:": playbackTransition.for("controls-repeat"),
              })}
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
                {...style(
                  playback.repeat === "one" ? "icon-ui--repeat-one" : "icon-ui--repeat",
                  "text-xl",
                )}
              ></span>
            </button>
          </section>

          <div {...style("flex mt-8 justify-center gap-2 max-split:short:mt-1")}>
            <button
              {...style(
                "inline-flex min-h-11 px-4 items-center gap-2 text-sm font-semibold rounded-full link-muted",
              )}
              type="button"
              onclick={() => {
                showPage(1);
              }}
            >
              <span {...style("icon-lucide--mic-vocal")}></span>
              {$t`Lyrics`}
            </button>
            <button
              {...style(
                "inline-flex min-h-11 px-4 items-center gap-2 text-sm font-semibold rounded-full link-muted",
              )}
              type="button"
              onclick={() => {
                showPage(2);
              }}
            >
              <span {...style("icon-lucide--list-music")}></span>
              {$t`Queue`}
            </button>
          </div>
        </div>

        <section
          {...style("flex mx-auto max-w-player-column flex-col gap-5 snap-start now-playing-grow")}
          id="lyrics"
          aria-label={$t`Lyrics and details`}
          data-page
          data-playback-transition-active={activePage === 1}
        >
          <div {...style("flex gap-2")} role="group" aria-label={$t`Show`}>
            {#each options as option (option.id)}
              <button
                {...style("min-h-9 px-4 text-sm font-semibold rounded-full border border-line", {
                  "aria-pressed:": "text-canvas bg-ink border-transparent",
                })}
                type="button"
                aria-pressed={detailView === option.id}
                onclick={() => {
                  detailView = option.id;
                }}
              >
                {option.label}
              </button>
            {/each}
          </div>
          <div {...style("pe-6")}>
            {#if detailView !== "lyrics"}
              <NowPlayingDetails view={detailView} />
            {:else if playback.lyrics}
              <Lyrics
                {...style("text-[clamp(1.35rem,3vw,2.25rem)]/[1.6] font-semibold")}
                lyrics={playback.lyrics}
                scrollRoot={scroller}
                follow={!preview && activePage === 1}
                bind:detached={lyricsDetached}
              />
            {:else}
              <p {...style("pt-10 text-center text-base text-muted")}>
                {$t`Lyrics are not available for this track.`}
              </p>
            {/if}
          </div>
        </section>

        <section
          {...style(
            "flex mx-auto max-w-player-queue flex-col snap-start snap-always now-playing-docked",
          )}
          id="queue"
          aria-label={$t`Queue`}
          data-page
          data-playback-transition-active={activePage === 2}
        >
          <PlaybackQueue mode="player" />
        </section>

        <!-- Compact mini-player shown on the lyrics and queue pages (hidden on the main controls page). -->
        <div
          {...style(
            "fixed inset-x-0 bottom-0 z-10 transition-[opacity,translate] duration-300 now-playing-dock",
            { "data-[hidden=true]:": "opacity-0 translate-y-4 pointer-events-none" },
          )}
          inert={activePage === 0}
          data-hidden={activePage === 0}
        >
          {#if lyricsDetached}
            <LyricsSyncButton
              {...style("absolute bottom-full left-1/2 mb-3 -translate-x-1/2")}
              onclick={() => {
                lyricsDetached = false;
              }}
            />
          {/if}
          <NowPlayingMini
            {...style(
              "mx-auto max-w-player-column p-2 bg-surface/85 rounded-ui-lg shadow-soft backdrop-blur-xl",
            )}
          />
        </div>
      {:else if app.player.idle}
        <div {...style("grid min-h-[60svh] place-items-center text-center")}>
          <div>
            <h1 {...style("text-2xl font-bold")}>
              {$t`Nothing playing`}
            </h1>
            <p {...style("mt-2 text-muted")}>
              {$t`Choose a track from your library to begin.`}
            </p>
          </div>
        </div>
      {/if}
    </article>
  </div>
{/if}

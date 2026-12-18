<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, tick, untrack } from "svelte";

  import TrackActions from "#lib/library/TrackActions.svelte";
  import { isVerticalSwipe } from "#lib/shell/swipe.ts";
  import { touchMove } from "#lib/shell/touch-move.ts";
  import { playbackArtworkTransition, playbackTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { nowPlayingTitleStyle } from "#lib/theme/text-fit.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { isolateFocus } from "#lib/ui/focus-isolation.ts";

  import type { NowPlayingSheetControl } from "./now-playing-sheet.ts";
  import { runPlaybackViewTransition } from "./playback-view-transition";
  import PlaybackDevicePicker from "./PlaybackDevicePicker.svelte";
  import PlaybackProgress from "./PlaybackProgress.svelte";
  import PlaybackQueue from "./PlaybackQueue.svelte";
  import PlaybackRemoteNotice from "./PlaybackRemoteNotice.svelte";
  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";
  import { trackAmbienceStyle } from "./track-ambience.ts";
  import { TrackSwipe } from "./track-swipe.svelte.ts";
  import TrackSwiper from "./TrackSwiper.svelte";

  let {
    preview = false,
    sheet,
  }: {
    /** Shown while the player bar is pulled up, before it opens: looks only. */
    preview?: boolean;
    /** Set when this lies over a page as a sheet, which a pull down puts away under the finger. */
    sheet?: NowPlayingSheetControl;
  } = $props();

  const app = useApp();
  const client = app.client;

  const playback = app.player.presentation;
  const swipeThreshold = 72;
  const swipe = new TrackSwipe(app.player);
  let previousMode = playback.mode;
  let swipeStartX: number | null = null;
  let swipeStartY: number | null = null;
  let swipeLastX: number | null = null;
  let swipeLastY: number | null = null;
  let sheetPull: { y: number; time: number }[] | null = null;

  let scroller = $state<HTMLElement>();
  let activePage = $state(0);
  // Where closing goes, which the close button points to: a sheet always goes down, back over the
  // page it lies on; the page of its own goes back into the sidebar when it came from there.
  const returnToSidebar = $derived(
    !sheet && previousMode === "desktop-panel" && app.player.panelView === "now-playing",
  );

  function updateActivePage() {
    if (!scroller?.clientHeight) {
      return;
    }
    activePage = Math.max(0, Math.min(2, Math.round(scroller.scrollTop / scroller.clientHeight)));
  }

  $effect(() => {
    if (preview) {
      return;
    }
    app.player.dismissFullPlayer = () => {
      void dismiss();
    };
    return () => {
      app.player.dismissFullPlayer = null;
    };
  });

  async function dismiss() {
    if (sheet) {
      sheet.close();
      return;
    }
    app.player.viewTransitionTarget = returnToSidebar ? "sidebar" : "player";
    await tick();
    const returnUrl = app.player.returnUrl ?? client.href("/");
    await runPlaybackViewTransition(() => goto(returnUrl, { replaceState: true }));
    app.player.viewTransitionTarget = null;
    app.player.returnUrl = null;
  }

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
    if (event.touches.length !== 1 || scrollElement.scrollTop > 1) {
      resetDismissSwipe();
      return;
    }
    const touch = event.touches[0];
    swipeStartX = swipeLastX = touch.clientX;
    swipeStartY = swipeLastY = touch.clientY;
  }

  function trackDismissSwipe(event: TouchEvent) {
    if (swipeStartX === null || swipeStartY === null || event.touches.length !== 1) {
      return;
    }
    const touch = event.touches[0];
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
      sheetPull = [...sheetPull, { y: touch.clientY, time: event.timeStamp }].filter(
        (sample) => event.timeStamp - sample.time < 100,
      );
      sheet.drag(Math.max(0, deltaY));
    }
  }

  function finishDismissSwipe(event: TouchEvent) {
    if (event.changedTouches.length === 1) {
      swipeLastX = event.changedTouches[0].clientX;
      swipeLastY = event.changedTouches[0].clientY;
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
        // A flick puts it away from anywhere, and so does a pull past a quarter of the way.
        sheet.release(velocity > 0.4 || (velocity > -0.3 && travelled > 0.25));
      } else if (
        isVerticalSwipe(swipeStartX, swipeStartY, swipeLastX, swipeLastY, "down", swipeThreshold)
      ) {
        void dismiss();
      }
    }
    resetDismissSwipe();
  }

  onMount(() => {
    requestAnimationFrame(updateActivePage);
  });

  // As a page of its own, this takes the place of the bar and the sidebar. As a sheet it lies
  // over them and leaves them as they are, since they show again while it is pulled away.
  $effect(() => {
    if (preview || sheet) {
      return;
    }
    const before = untrack(() => playback.mode);
    previousMode = before;
    playback.transition({ type: "show", mode: "expanded" });
    return () => {
      playback.transition({ type: "show", mode: before });
    };
  });

  // The title sizes itself in container units of this box (see text-fit.ts).
  const titleBox = style.ref("title");
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === "Escape" && !preview) {
      void dismiss();
    }
  }}
/>

<article
  bind:this={scroller}
  use:isolateFocus={!preview}
  use:touchMove={trackDismissSwipe}
  {...style(
    "fixed inset-0 z-80 overflow-x-hidden overflow-y-auto bg-canvas snap-y snap-mandatory scroll-smooth now-playing-safe ambient-stage",
    !preview && playbackTransition.for("surface"),
    style.forward({
      style: playback.current && trackAmbienceStyle(playback.current, swipe.toward),
    }),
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
  <div
    {...style(
      "fixed inset-x-0 z-10 flex items-start justify-between pointer-events-none now-playing-actions",
    )}
  >
    <button
      {...style(
        "text-inherit bg-surface/80 backdrop-blur-xl pointer-events-auto button-icon-shape button-size-lg",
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
      <div {...style("flex items-center gap-2 pointer-events-auto")}>
        <div
          {...style("grid size-11 place-items-center bg-surface/80 rounded-full backdrop-blur-xl")}
        >
          <PlaybackDevicePicker id="mobile-playback-devices" />
        </div>
        <div
          {...style("grid size-11 place-items-center bg-surface/80 rounded-full backdrop-blur-xl")}
        >
          <TrackActions track={playback.current} triggerStyle={style("text-inherit")} />
        </div>
      </div>
    {/if}
  </div>

  {#if playback.current}
    <div
      use:swipe.gesture
      {...style(
        "flex mx-auto max-w-5xl flex-col items-center justify-center touch-pan-y snap-start snap-always now-playing-section",
      )}
      id="now-playing"
      data-playback-transition-active={activePage === 0}
    >
      <TrackSwiper {...style("w-full")} {swipe} track={playback.current} wide>
        {#snippet pane(track, current)}
          <div {...style("flex min-w-0 flex-col items-center")}>
            <a
              {...style(
                "block overflow-hidden w-fit max-w-full flex-none rounded-artwork shadow-(shadow:--shadow-artwork-stage) transition-transform",
                "motion-reduce:transition-none actionable:ah:scale-[1.01]",
                current && { "playback-active:": playbackArtworkTransition.for("artwork") },
              )}
              href={client.href(
                track.albumId ? `/albums/${encodeURIComponent(track.albumId)}` : "/albums",
              )}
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
                "mt-7 w-full min-w-0 text-center select-text now-playing-primary-meta",
              )}
            >
              <h1
                {...style(
                  "line-clamp-3 mx-auto max-w-[24ch] text-[length:clamp(var(--now-playing-title-min),var(--now-playing-title-fluid),var(--now-playing-title-max))] leading-[1.08] font-bold tracking-tight text-balance",
                  style.forward({ style: nowPlayingTitleStyle(track.title) }),
                )}
              >
                <span
                  {...style(
                    current && { "playback-active:": playbackTransition.for("text-title") },
                  )}
                >
                  {track.title}
                </span>
              </h1>
              {#if track.primaryArtistId}
                <a
                  {...style("block truncate mt-2 text-lg link-muted")}
                  href={client.href(`/artists/${encodeURIComponent(track.primaryArtistId)}`)}
                >
                  <span
                    {...style(
                      current && { "playback-active:": playbackTransition.for("text-artist") },
                    )}
                  >
                    {track.artist}
                  </span>
                </a>
              {:else}
                <span {...style("truncate mt-2 text-lg text-muted")}>
                  <span
                    {...style(
                      current && { "playback-active:": playbackTransition.for("text-artist") },
                    )}
                  >
                    {track.artist}
                  </span>
                </span>
              {/if}
              {#if track.albumId}
                <a
                  {...style("block truncate mt-1 text-sm link-muted")}
                  href={client.href(`/albums/${encodeURIComponent(track.albumId)}`)}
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

      <PlaybackProgress
        {...style("mt-8 w-full max-w-2xl now-playing-primary-progress")}
        value={playback.positionSeconds}
        duration={playback.durationSeconds}
        transition="active"
        onseek={(value) => {
          playback.seek(value);
        }}
      />

      <section
        {...style(
          "flex mt-4 w-full max-w-xl items-center justify-between now-playing-primary-controls",
          { "playback-active:": playbackTransition.for("controls") },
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
          <span {...style("icon-lucide--shuffle text-xl")}></span>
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
          <span {...style("icon-lucide--skip-back text-2xl")}></span>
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
          <span {...style("icon-lucide--skip-forward text-2xl")}></span>
        </button>
        <button
          {...style("relative button-icon button-size-lg aria-pressed:text-accent-text", {
            "data-[repeat=one]:after:": "absolute right-1.5 bottom-1 content-['1']",
            "playback-active:": playbackTransition.for("controls-repeat"),
          })}
          type="button"
          aria-pressed={playback.repeat !== "off"}
          aria-label={playback.repeat === "off"
            ? $t`Repeat off`
            : playback.repeat === "one"
              ? $t`Repeat one track`
              : $t`Repeat all tracks`}
          data-repeat={playback.repeat}
          onclick={() => {
            playback.cycleRepeat();
          }}
        >
          <span {...style("icon-lucide--repeat-2 text-xl")}></span>
        </button>
      </section>

      <div {...style("space-y-3 mt-8 text-center")}>
        <PlaybackRemoteNotice
          {...style({ "playback-active:": playbackTransition.for("remote-notice") })}
        />
        <a
          {...style(
            "inline-flex min-h-11 px-4 items-center gap-2 text-sm font-semibold rounded-full link-muted now-playing-primary-next",
          )}
          href="#lyrics"
        >
          {$t`Lyrics`}
          <span {...style("icon-lucide--chevrons-down")}></span>
        </a>
      </div>
    </div>

    <section
      {...style(
        "flex mx-auto max-w-5xl flex-col text-center snap-start snap-always now-playing-lyrics",
      )}
      id="lyrics"
      aria-label={$t`Lyrics`}
      data-playback-transition-active={activePage === 1}
    >
      <div {...style("mx-auto min-w-0 max-sm:w-full max-sm:px-14")}>
        <h1 {...style("line-clamp-2 text-2xl leading-tight font-bold text-balance")}>
          <span {...style({ "playback-active:": playbackTransition.for("text-title") })}>
            {playback.current.title}
          </span>
        </h1>
        {#if playback.current.primaryArtistId}
          <a
            {...style("block truncate mt-1 link-muted")}
            href={client.href(`/artists/${encodeURIComponent(playback.current.primaryArtistId)}`)}
          >
            <span {...style({ "playback-active:": playbackTransition.for("text-artist") })}>
              {playback.current.artist}
            </span>
          </a>
        {:else}
          <p {...style("truncate mt-1 text-muted")}>
            <span {...style({ "playback-active:": playbackTransition.for("text-artist") })}>
              {playback.current.artist}
            </span>
          </p>
        {/if}
      </div>

      <div {...style("grid py-now-playing-stage flex-1 place-items-center")}>
        <p
          {...style(
            "max-w-4xl text-[clamp(1.45rem,3.2vw,2.85rem)]/[1.55] font-semibold whitespace-pre-wrap",
            "data-[no-lyrics=true]:text-center data-[no-lyrics=true]:text-muted",
          )}
          data-no-lyrics={!playback.lyrics}
        >
          {playback.lyrics ?? $t`Lyrics are not available for this track.`}
        </p>
      </div>

      <div
        {...style(
          "sticky bottom-0 mx-auto w-full max-w-2xl px-4 py-3 bg-canvas/40 rounded-ui-md backdrop-blur-xl",
        )}
      >
        <div {...style("flex mb-2 justify-center")}>
          <PlaybackRemoteNotice
            {...style({ "playback-active:": playbackTransition.for("remote-notice") })}
          />
        </div>
        <PlaybackProgress
          value={playback.positionSeconds}
          duration={playback.durationSeconds}
          transition="active"
          showTimes={false}
          onseek={(value) => {
            playback.seek(value);
          }}
        />
        <div {...style("flex mt-3 items-center justify-center gap-6")}>
          <button
            {...style(
              "text-inherit bg-transparent button-icon-shape button-size-lg actionable:ah:bg-hover",
              { "playback-active:": playbackTransition.for("controls-previous") },
            )}
            type="button"
            aria-label={$t`Previous`}
            onclick={() => {
              playback.playPrevious();
            }}
          >
            <span {...style("icon-lucide--skip-back text-xl")}></span>
          </button>
          <button
            {...style("button-playback button-size-xl", {
              "playback-active:": playbackTransition.for("controls-play-pause"),
            })}
            type="button"
            aria-label={playback.playing ? $t`Pause` : $t`Play`}
            onclick={() => {
              playback.toggle();
            }}
          >
            <PlaybackToggleIcon {...style("size-6")} playing={playback.playing} />
          </button>
          <button
            {...style(
              "text-inherit bg-transparent button-icon-shape button-size-lg actionable:ah:bg-hover",
              { "playback-active:": playbackTransition.for("controls-next") },
            )}
            type="button"
            aria-label={$t`Next`}
            onclick={() => {
              playback.playNext();
            }}
          >
            <span {...style("icon-lucide--skip-forward text-xl")}></span>
          </button>
        </div>
      </div>
    </section>

    <section
      {...style("flex mx-auto max-w-4xl flex-col snap-start snap-always now-playing-section")}
      id="queue"
      aria-label={$t`Queue`}
      data-playback-transition-active={activePage === 2}
    >
      <PlaybackQueue mode="player" />
    </section>
  {:else if app.player.restoreStatus === "ready"}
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

<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import { isVerticalSwipe } from "#lib/shell/swipe.ts";
  import {
    playbackArtworkTransition,
    playbackFooterTransition,
    playbackTransition,
  } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { placeholderArtworkAccent } from "#lib/theme/placeholder-artwork.ts";
  import { ambientPaletteStyle } from "#lib/theme/visual-palette.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import Slider from "#lib/ui/Slider.svelte";

  import DesktopNowPlayingPanel from "./DesktopNowPlayingPanel.svelte";
  import { runPlaybackViewTransition } from "./playback-view-transition";
  import PlaybackDevicePicker from "./PlaybackDevicePicker.svelte";
  import PlaybackProgress from "./PlaybackProgress.svelte";
  import PlaybackRemoteNotice from "./PlaybackRemoteNotice.svelte";
  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";
  import { TrackSwipe } from "./track-swipe.svelte.ts";
  import TrackSwiper from "./TrackSwiper.svelte";

  const app = useApp();
  const client = app.client;

  const playback = app.player.presentation;
  const swipeThreshold = 64;
  const swipe = new TrackSwipe(app.player);

  let swipeStartX: number | null = null;
  let swipeStartY: number | null = null;
  let swipeLastX: number | null = null;
  let swipeLastY: number | null = null;
  let lastAudibleVolume = $state(playback.volume > 0 ? playback.volume : 0.72);

  $effect(() => {
    if (playback.volume > 0) {
      lastAudibleVolume = playback.volume;
    }
  });

  function toggleMute() {
    if (playback.volume > 0) {
      lastAudibleVolume = playback.volume;
      playback.setVolume(0);
      return;
    }
    playback.setVolume(lastAudibleVolume || 0.72);
  }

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

  async function openFullPlayer(event?: MouseEvent) {
    if (
      event &&
      (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    ) {
      return;
    }
    event?.preventDefault();
    app.player.returnUrl = `${location.pathname}${location.search}${location.hash}`;
    app.player.viewTransitionTarget = "player";
    await tick();
    await runPlaybackViewTransition(() => goto(client.href("/now-playing")));
  }

  function resetOpenSwipe() {
    swipeStartX = null;
    swipeStartY = null;
    swipeLastX = null;
    swipeLastY = null;
  }

  function beginOpenSwipe(event: TouchEvent) {
    if (event.touches.length !== 1) {
      resetOpenSwipe();
      return;
    }
    const touch = event.touches[0];
    swipeStartX = swipeLastX = touch.clientX;
    swipeStartY = swipeLastY = touch.clientY;
  }

  function trackOpenSwipe(event: TouchEvent) {
    if (swipeStartX === null || swipeStartY === null || event.touches.length !== 1) {
      return;
    }
    const touch = event.touches[0];
    swipeLastX = touch.clientX;
    swipeLastY = touch.clientY;
    const deltaX = swipeLastX - swipeStartX;
    const deltaY = swipeLastY - swipeStartY;
    if (deltaY < -8 && Math.abs(deltaY) > Math.abs(deltaX)) {
      event.preventDefault();
    }
  }

  function finishOpenSwipe(event: TouchEvent) {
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
      if (isVerticalSwipe(swipeStartX, swipeStartY, swipeLastX, swipeLastY, "up", swipeThreshold)) {
        void openFullPlayer();
      }
    }
    resetOpenSwipe();
  }

  function togglePanel(view: "now-playing" | "queue") {
    if (playback.mode === "desktop-panel" && app.player.panelView === view) {
      playback.transition({ type: "collapse" });
      return;
    }
    app.player.panelView = view;
    playback.transition({ type: "show", mode: "desktop-panel" });
  }

  const playerBar = style.ref("player");
</script>

<DesktopNowPlayingPanel />

{#if playback.current}
  <footer
    use:swipe.gesture
    {...style(
      playerBar,
      playerBar.asContainer("inline-size"),
      "fixed right-0 bottom-(--player-bottom-offset,0) left-0 z-70 grid px-3 py-1.5 grid-cols-[1fr_minmax(20rem,1.4fr)_1fr] items-center gap-5 border-line border-t backdrop-blur-2xl player-bar ambient-player",
      "max-shell:grid-cols-[minmax(0,1fr)_auto] max-shell:gap-2",
      { "playback-player:": playbackTransition.for("surface") },
      style.forward({
        style: ambientPaletteStyle({
          accent: playback.artwork
            ? playback.current.accent
            : placeholderArtworkAccent(playback.current.albumId ?? playback.current.id),
          palette: playback.current.artwork?.palette,
          seed: playback.current.albumId ?? playback.current.id,
        }),
      }),
    )}
    data-sideways-swipe
    ontouchstart={beginOpenSwipe}
    ontouchmove={trackOpenSwipe}
    ontouchend={finishOpenSwipe}
    ontouchcancel={resetOpenSwipe}
  >
    <span
      {...style(
        "absolute top-1 left-1/2 hidden h-0.5 w-8 bg-muted/50 rounded-full -translate-x-1/2 pointer-events-none [@media(hover:none)_and_(pointer:coarse)]:block",
      )}
      aria-hidden="true"
    ></span>
    <a
      {...style("flex min-w-0 items-center gap-3")}
      href={client.href("/now-playing")}
      aria-label={$t`Open Now Playing`}
      onclick={(event) => {
        void openFullPlayer(event);
      }}
    >
      <TrackSwiper {...style("flex-1")} {swipe} track={playback.current}>
        {#snippet pane(track, current)}
          <div {...style("flex min-w-0 items-center gap-3")}>
            <span
              {...style(
                "flex-none",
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
            <div
              {...style(
                "relative grid min-w-0",
                app.player.hub.target === "local" ? "gap-1" : "gap-0.25",
              )}
            >
              <strong
                {...style(
                  "line-clamp-2 leading-tight",
                  current && { "playback-player:": playbackTransition.for("text-title") },
                )}
              >
                {track.title}
              </strong>
              <span
                {...style(
                  "truncate text-muted text-xs",
                  current && { "playback-player:": playbackTransition.for("text-artist") },
                )}
              >
                {track.artist}
              </span>
              {#if current}
                <span
                  {...style("absolute truncate text-muted text-xs", {
                    "playback-player:": playbackTransition.for("text-album"),
                  })}><!-- Intentionally empty. Only for view transition. --></span
                >
              {/if}
              <PlaybackRemoteNotice
                {...style(
                  current && { "playback-player:": playbackTransition.for("remote-notice") },
                )}
              />
            </div>
          </div>
        {/snippet}
      </TrackSwiper>
    </a>
    <div {...style("grid gap-1 max-shell:flex max-shell:justify-end")}>
      <div {...style("flex items-center justify-center gap-3", playbackTransition.for("controls"))}>
        <button
          {...style(
            "button-icon aria-pressed:text-accent-text max-sm:hidden",
            playbackTransition.for("controls-shuffle"),
          )}
          type="button"
          aria-pressed={playback.shuffle}
          aria-label={playback.shuffle ? $t`Disable shuffle` : $t`Enable shuffle`}
          onclick={() => {
            playback.toggleShuffle();
          }}
        >
          <span {...style("icon-lucide--shuffle")}></span>
        </button>
        <button
          {...style("button-icon", playbackTransition.for("controls-previous"))}
          type="button"
          aria-label={$t`Previous`}
          onclick={() => {
            playback.playPrevious();
          }}
        >
          <span {...style("icon-lucide--skip-back text-xl")}></span>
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
          <span {...style("icon-lucide--skip-forward text-xl")}></span>
        </button>
        <button
          {...style(
            "relative button-icon aria-pressed:text-accent-text max-sm:hidden",
            {
              "data-[repeat=one]:after:":
                "absolute right-1 bottom-0.5 content-['1'] text-[0.55rem]",
            },
            playbackTransition.for("controls-repeat"),
          )}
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
          <span {...style("icon-lucide--repeat-2")}></span>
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
      <PlaybackDevicePicker placement="above" />
      <button
        {...style("button-icon aria-expanded:text-accent-text")}
        type="button"
        aria-label={$t`Now Playing`}
        aria-expanded={playback.mode === "desktop-panel" && app.player.panelView === "now-playing"}
        onclick={() => {
          togglePanel("now-playing");
        }}
      >
        <span {...style("icon-lucide--panel-right-open text-xl")}></span>
      </button>
      <button
        {...style("button-icon aria-expanded:text-accent-text")}
        type="button"
        aria-label={$t`Queue`}
        aria-expanded={playback.mode === "desktop-panel" && app.player.panelView !== "now-playing"}
        onclick={() => {
          togglePanel("queue");
        }}
      >
        <span {...style("icon-lucide--list-music text-xl")}></span>
      </button>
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
            toggleMute();
          }}
        >
          <span
            {...style(
              playback.volume === 0
                ? "icon-lucide--volume-x"
                : playback.volume < 0.5
                  ? "icon-lucide--volume-1"
                  : "icon-lucide--volume-2",
            )}
          ></span>
        </button>
        <Slider
          {...style("w-24 flex-none")}
          label={$t`Volume`}
          value={playback.volume}
          max={1}
          step={0.01}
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

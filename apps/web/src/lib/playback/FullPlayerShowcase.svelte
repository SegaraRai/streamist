<script lang="ts">
  import { writesWithoutSpaces } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import { playbackArtworkTransition, playbackTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { isolateFocus } from "#lib/ui/focus-isolation.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import type { FullPlayerView } from "./full-player.ts";
  import Lyrics from "./Lyrics.svelte";
  import LyricsSyncButton from "./LyricsSyncButton.svelte";
  import NowPlayingDetails from "./NowPlayingDetails.svelte";
  import PlaybackDevicePicker from "./PlaybackDevicePicker.svelte";
  import PlaybackProgress from "./PlaybackProgress.svelte";
  import PlaybackQueue from "./PlaybackQueue.svelte";
  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";
  import { trackAmbienceStyle } from "./track-ambience.ts";

  let {
    view = $bindable(),
    preview = false,
    returnToSidebar,
    ondismiss,
  }: {
    view: FullPlayerView;
    /** True while rendered as a non-interactive preview during the opening transition. */
    preview?: boolean;
    /** True when closing should animate back into the desktop sidebar rather than the bottom bar. */
    returnToSidebar: boolean;
    ondismiss: () => void;
  } = $props();

  const IDLE_MS = 3000;

  const app = useApp();
  const client = app.client;
  const playback = app.player.presentation;

  let queueOpen = $state(false);
  let idle = $state(false);
  let lyricsDetached = $state(false);
  let root = $state<HTMLElement>();
  let stage = $state<HTMLElement>();

  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  // Auto-hide playback chrome after IDLE_MS of inactivity, keeping it visible while hovered or focused.
  function wake() {
    idle = false;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!root?.querySelector("[data-chrome]:is(:hover,:focus-within)")) {
        idle = true;
      }
    }, IDLE_MS);
  }

  $effect(() => {
    wake();
    return () => {
      clearTimeout(idleTimer);
    };
  });

  const emptyView = $derived(
    (view === "lyrics" && !playback.lyrics) ||
      (view === "credits" && playback.credits.length === 0) ||
      (view === "file" && !playback.current?.sourceFile),
  );

  const views = $derived([
    { id: "lyrics", label: $t`Lyrics` },
    { id: "credits", label: $t`Credits` },
    { id: "file", label: $t`File` },
  ] as const);
</script>

<article
  bind:this={root}
  {@attach isolateFocus(!preview)}
  {...style(
    "grid overflow-hidden overscroll-contain bg-canvas now-playing-lip ambient-stage",
    "data-[idle=true]:cursor-none",
    playbackTransition.for("surface"),
    style.forward({ style: playback.current && trackAmbienceStyle(playback.current) }),
  )}
  inert={preview}
  tabindex="-1"
  role={preview ? undefined : "dialog"}
  aria-label={$t`Now Playing`}
  aria-modal={preview ? undefined : "true"}
  aria-hidden={preview || undefined}
  data-idle={idle}
  data-playback-transition-active="true"
  onpointermove={wake}
  onpointerdown={wake}
  onkeydown={wake}
  onfocusin={wake}
>
  <header
    {...style(
      "absolute inset-x-0 top-0 z-10 flex px-6 py-5 items-center justify-between gap-4 transition-opacity duration-500 title-bar-end title-bar:h-(--app-header-height) title-bar:py-0",
      "in-data-[idle=true]:opacity-0",
    )}
    data-chrome
    data-title-bar-content
  >
    <button
      {...style(
        "text-inherit bg-surface/60 backdrop-blur-xl button-icon-shape button-size-lg title-bar-fade actionable:ah:bg-[linear-gradient(var(--hover),var(--hover))]",
      )}
      type="button"
      aria-label={$t`Close Now Playing`}
      data-tooltip={$t`Close (Esc)`}
      onclick={ondismiss}
    >
      <span
        {...style("icon-lucide--chevron-down text-2xl data-[return-to-sidebar=true]:-rotate-90")}
        data-return-to-sidebar={returnToSidebar}
      ></span>
    </button>
    {#if playback.current}
      <div
        {...style(
          "flex p-1 items-center gap-1 bg-surface/60 rounded-full backdrop-blur-xl title-bar-fade title-bar:p-0",
        )}
        role="toolbar"
        aria-label={$t`Now Playing views`}
      >
        <!-- Place device picker first so displaying a remote device name does not shift the view buttons. -->
        <PlaybackDevicePicker
          id="showcase-playback-devices"
          named
          triggerStyle={style("text-inherit button-size-md")}
        />
        <span {...style("mx-1 h-5 w-px bg-line")}></span>
        {#each views as option (option.id)}
          <button
            {...style("button-icon-toggle button-size-md")}
            type="button"
            aria-label={option.label}
            aria-pressed={view === option.id}
            data-tooltip={option.label}
            onclick={() => {
              view = view === option.id ? "artwork" : option.id;
            }}
          >
            <span
              {...style(
                "text-lg",
                {
                  lyrics: "icon-lucide--mic-vocal",
                  credits: "icon-lucide--users",
                  file: "icon-lucide--file-audio",
                }[option.id],
              )}
            ></span>
          </button>
        {/each}
        <button
          {...style("button-icon-toggle button-size-md")}
          type="button"
          aria-label={$t`Queue`}
          aria-pressed={queueOpen}
          data-tooltip={$t`Queue`}
          onclick={() => {
            queueOpen = !queueOpen;
          }}
        >
          <span {...style("icon-lucide--list-music text-lg")}></span>
        </button>
        <TrackActions
          track={playback.current}
          defaultMenu
          context="full-player"
          triggerStyle={style("text-inherit button-size-md")}
        />
      </div>
    {/if}
  </header>

  {#if playback.current}
    {#if view === "artwork"}
      <div
        {...style(
          "grid min-h-0 px-16 py-24 grid-cols-[auto_minmax(0,clamp(34rem,30vw,52rem))] items-center justify-center gap-16",
        )}
      >
        {@render cover("showcase")}
        <div {...style("min-w-0")}>
          {@render meta("large")}
        </div>
      </div>
    {:else}
      <!-- Split layout: move artwork and controls into the left column beside the lyrics/details pane. -->
      <div
        {...style(
          "grid mx-auto min-h-0 w-full max-w-[150rem] ps-16 pe-8 grid-cols-[minmax(0,var(--full-player-column))_minmax(0,1fr)] items-center gap-16 full-player-columns",
        )}
      >
        <div {...style("grid gap-6")}>
          {@render cover("sidebar")}
          {@render meta("small")}
        </div>
        {#if emptyView}
          <!-- Center the empty-state message vertically in the right pane. -->
          <div {...style("grid h-svh place-items-center text-center text-muted")}>
            <div {...style("grid justify-items-center gap-4")}>
              <span
                {...style(
                  "text-[clamp(2.5rem,3vw,4rem)] opacity-60",
                  {
                    lyrics: "icon-lucide--mic-vocal",
                    credits: "icon-lucide--users",
                    file: "icon-lucide--file-question",
                  }[view],
                )}
              ></span>
              <p {...style("text-[clamp(1.125rem,1.2vw,1.75rem)]")}>
                {view === "lyrics"
                  ? $t`Lyrics are not available for this track.`
                  : view === "credits"
                    ? $t`No credits for this track.`
                    : $t`Original file unavailable`}
              </p>
            </div>
          </div>
        {:else}
          <div {...style("relative min-w-0")}>
            <div
              bind:this={stage}
              {@attach scrollbar()}
              {...style("overflow-y-auto overscroll-contain h-svh min-h-0 pe-8 full-player-lyrics")}
            >
              {#if view === "lyrics" && playback.lyrics}
                <Lyrics
                  {...style(
                    "max-w-[32em] text-[clamp(1.75rem,2.4vw,4.5rem)]/normal font-bold tracking-tight",
                  )}
                  lyrics={playback.lyrics}
                  scrollRoot={stage}
                  bind:detached={lyricsDetached}
                />
              {:else if view !== "lyrics"}
                <NowPlayingDetails
                  {...style("max-w-[40em] text-[clamp(1rem,1.15vw,1.75rem)]")}
                  {view}
                />
              {/if}
            </div>
            <!-- Outside the scroller, whose mask fades out its bottom edge. -->
            {#if lyricsDetached}
              <LyricsSyncButton
                {...style("absolute bottom-8 left-1/2 -translate-x-1/2")}
                onclick={() => {
                  lyricsDetached = false;
                }}
              />
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    {#if queueOpen}
      <aside
        {...style(
          "absolute top-20 right-6 bottom-6 z-10 flex w-[min(26rem,36vw)] p-4 flex-col bg-surface/75 rounded-ui-lg shadow-soft backdrop-blur-2xl",
          "[--queue-overscroll-behavior:contain]",
        )}
        aria-label={$t`Queue`}
        data-chrome
      >
        <PlaybackQueue mode="player" />
      </aside>
    {/if}
  {:else if app.player.idle}
    <div {...style("grid place-items-center text-center")}>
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

{#snippet cover(size: "showcase" | "sidebar")}
  {#if playback.current}
    {const track = $derived(playback.current)}
    <a
      {...style(
        "block overflow-hidden rounded-artwork shadow-(shadow:--shadow-artwork-stage)",
        size === "sidebar" ? "w-full" : "w-fit",
        { "playback-active:": playbackArtworkTransition.for("artwork") },
      )}
      {...
        track.albumId
          ? collectionLink(client, { kind: "album", id: track.albumId })
          : { href: client.href("/albums") }
      }
      aria-label={track.album}
    >
      <Artwork id={track.albumId ?? track.id} title={track.album} artwork={track.artwork} {size} />
    </a>
  {/if}
{/snippet}

{#snippet meta(scale: "large" | "small")}
  {#if playback.current}
    {const track = $derived(playback.current)}
    <div {...style("min-w-0")}>
      <h1
        {...style(
          "line-clamp-3 font-bold tracking-tight select-text phrase-wrap",
          !writesWithoutSpaces(track.title) && "text-balance",
          scale === "large"
            ? "text-[clamp(2.25rem,3.6vw,6.5rem)]/tight"
            : "text-[clamp(1.5rem,1.8vw,3rem)]/tight",
        )}
      >
        <span
          {...style({ "playback-active:": playbackTransition.for("text-title") })}
          lang={track.lang}
        >
          {track.title}
        </span>
      </h1>
      <p {...style("truncate mt-3 text-[clamp(1.25rem,1.2vw,2rem)] text-muted")}>
        <span {...style({ "playback-active:": playbackTransition.for("text-artist") })}>
          <ArtistLine
            text={track.artist}
            credits={track.credits}
            artistId={track.primaryArtistId}
          />
        </span>
      </p>
      {#if scale === "large" && track.album}
        <p {...style("truncate mt-1 text-[clamp(1rem,0.9vw,1.5rem)] text-muted")}>
          <span {...style({ "playback-active:": playbackTransition.for("text-album") })}>
            {track.album}
          </span>
        </p>
      {/if}

      <PlaybackProgress
        {...style("mt-8 max-w-showcase-progress")}
        value={playback.positionSeconds}
        duration={playback.durationSeconds}
        transition="active"
        onseek={(value) => {
          playback.seek(value);
        }}
      />

      <div
        {...style(
          "flex mt-3 items-center gap-2 transition-opacity duration-500 in-data-[idle=true]:opacity-0",
        )}
        role="group"
        aria-label={$t`Playback controls`}
        data-chrome
      >
        <button
          {...style("button-icon button-size-md aria-pressed:text-accent-text")}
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
          {...style(
            "text-inherit bg-transparent button-icon-shape button-size-lg actionable:ah:bg-hover",
          )}
          type="button"
          aria-label={$t`Previous`}
          onclick={() => {
            playback.playPrevious();
          }}
        >
          <span {...style("icon-ui--previous text-xl")}></span>
        </button>
        <button
          {...style("button-playback button-size-xl")}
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
          )}
          type="button"
          aria-label={$t`Next`}
          onclick={() => {
            playback.playNext();
          }}
        >
          <span {...style("icon-ui--next text-xl")}></span>
        </button>
        <button
          {...style("button-icon button-size-md aria-pressed:text-accent-text")}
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
    </div>
  {/if}
{/snippet}

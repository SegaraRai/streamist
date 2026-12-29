<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { writesWithoutSpaces } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { playbackArtworkTransition, playbackTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import { currentLyricsLine } from "./lyrics-line.svelte.ts";
  import { runPlaybackViewTransition } from "./playback-view-transition.ts";
  import PlaybackHistory from "./PlaybackHistory.svelte";
  import PlaybackQueue from "./PlaybackQueue.svelte";
  import { trackAmbienceStyle } from "./track-ambience.ts";

  const LYRICS_LINES = 6;

  const app = useApp();
  const client = app.client;
  const playback = app.player.presentation;
  const lyricsLine = currentLyricsLine(playback);

  let restoreFocus: HTMLElement | null = null;
  let wasOpen = false;

  let panel = $state<HTMLElement>();

  const currentView = $derived(app.player.ui.panelView === "now-playing");
  const queueView = $derived(app.player.ui.panelView === "queue");
  // Start one line before the active line so the currently sung line stays visible with context.
  const firstLine = $derived(
    Math.max(
      0,
      Math.min(lyricsLine.index - 1, (playback.lyrics?.lines?.length ?? 0) - LYRICS_LINES),
    ),
  );

  function close() {
    playback.transition({ type: "collapse" });
  }

  async function openFullPlayer(event: MouseEvent) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    app.player.ui.returnUrl = `${location.pathname}${location.search}${location.hash}`;
    app.player.ui.viewTransitionTarget = "sidebar";
    await tick();
    await runPlaybackViewTransition(() => goto(client.href("/now-playing")));
  }

  $effect(() => {
    const open = playback.mode === "desktop-panel";
    if (open && !wasOpen) {
      restoreFocus = document.activeElement as HTMLElement | null;
    }
    if (!open && wasOpen) {
      restoreFocus?.focus();
    }
    wasOpen = open;
  });

  const sidebarPanel = style.ref("sidebar");
</script>

<svelte:window
  onkeydown={(event) => {
    // Let Escape close overlays above the panel first (Now Playing sheet, modal dialogs, or popovers).
    if (
      event.key === "Escape" &&
      playback.mode === "desktop-panel" &&
      !page.state.nowPlayingSheet &&
      !document.querySelector("dialog:modal, :popover-open")
    ) {
      close();
    }
  }}
/>

<button
  {...style(
    "fixed inset-0 z-55 hidden bg-black/55 backdrop-blur-xs playback-sidebar-scrim max-wide-shell:block",
  )}
  type="button"
  aria-label={$t`Close sidebar`}
  data-tooltip=""
  data-open={playback.mode === "desktop-panel"}
  onclick={close}
></button>

<aside
  bind:this={panel}
  {@attach scrollbar()}
  {...style(
    sidebarPanel,
    "fixed top-0 right-0 z-60 overflow-y-auto overscroll-contain w-(--queue-drawer-width) bg-surface border-line border-l scroll-pt-28 playback-sidebar ambient-panel top-row:scroll-pt-24",
    { "playback-sidebar:data-[view=now-playing]:": playbackTransition.for("surface") },
    style.forward({
      style: playback.current ? trackAmbienceStyle(playback.current) : null,
    }),
  )}
  inert={playback.mode !== "desktop-panel" || Boolean(page.state.nowPlayingSheet)}
  aria-hidden={playback.mode !== "desktop-panel"}
  aria-label={
    currentView && playback.current ? $t`Now Playing overview` : $t`Queue and playback history`
  }
  data-inert-managed
  data-open={playback.mode === "desktop-panel"}
  data-has-player={Boolean(playback.current)}
  data-ambient={currentView && Boolean(playback.current)}
  data-view={app.player.ui.panelView}
>
  <header
    {...style(
      "top-0 z-10 flex items-center justify-between gap-3 playback-sidebar-header now-playing-panel-inset",
      {
        [sidebarPanel("data-[ambient=false]")]: "sticky bg-surface",
        [sidebarPanel("data-[view=now-playing]")]: "max-shell:pb-3",
      },
    )}
    data-title-bar-content
  >
    <strong {...style("block truncate text-sm text-accent-text")}>
      {currentView && playback.current ? $t`Playing now` : $t`Listening activity`}
    </strong>
    <button
      {...style("button-icon button-size-lg title-bar-button")}
      type="button"
      aria-label={$t`Close sidebar`}
      onclick={close}
    >
      <!-- Use a panel-close icon in title-bar mode to avoid showing a second X next to the window close button. -->
      <span {...style("icon-lucide--x text-xl title-bar:hidden")}></span>
      <span {...style("hidden title-bar:grid")}>
        <span {...style("icon-lucide--panel-right-close text-base")}></span>
      </span>
    </button>
  </header>

  {#if currentView && playback.current}
    <div {...style("text-center select-text now-playing-panel-bottom now-playing-panel-inset")}>
      <a
        {...style(
          "grid mx-auto w-full place-items-center rounded-xl transition-transform select-none motion-reduce:transition-none actionable:ah:scale-[1.01]",
          { "playback-sidebar:": playbackArtworkTransition.for("artwork") },
        )}
        href={client.href("/now-playing")}
        aria-label={$t`Open Now Playing`}
        onclick={(event) => {
          void openFullPlayer(event);
        }}
      >
        <Artwork
          id={playback.current.albumId ?? playback.current.id}
          title={playback.current.album}
          artwork={playback.artwork ?? undefined}
          size="sidebar"
        />
      </a>
      <a
        {...style(
          "line-clamp-2 mx-auto mt-5 max-w-[24ch] text-xl leading-snug font-bold phrase-wrap link",
          !writesWithoutSpaces(playback.current.title) && "text-balance",
        )}
        href={client.href("/now-playing")}
        onclick={(event) => {
          void openFullPlayer(event);
        }}
      >
        <span
          {...style({ "playback-sidebar:": playbackTransition.for("text-title") })}
          lang={playback.current.lang}
        >
          {playback.current.title}
        </span>
      </a>
      <span {...style("block truncate mt-2 text-muted")}>
        <span {...style({ "playback-sidebar:": playbackTransition.for("text-artist") })}>
          <ArtistLine
            text={playback.current.artist}
            credits={playback.current.credits}
            artistId={playback.current.primaryArtistId}
          />
        </span>
      </span>
      {#if playback.current.albumId}
        <a
          {...style("block truncate mt-1 text-sm link-muted")}
          {...collectionLink(client, { kind: "album", id: playback.current.albumId })}
        >
          <span {...style({ "playback-sidebar:": playbackTransition.for("text-album") })}>
            {playback.current.album}
          </span>
        </a>
      {:else}
        <span {...style("block truncate mt-1 text-sm text-muted")}>
          <span {...style({ "playback-sidebar:": playbackTransition.for("text-album") })}>
            {playback.current.album}
          </span>
        </span>
      {/if}

      {#if playback.lyrics}
        <section {...style("mt-6 pt-5 text-left border-line border-t")}>
          <h2 {...style("font-semibold")}>
            {$t`Lyrics`}
          </h2>
          {#if playback.lyrics.lines}
            <div {...style("overflow-hidden mt-3 h-36 leading-6 whitespace-pre-wrap")}>
              {#each
                playback.lyrics.lines.slice(firstLine, firstLine + LYRICS_LINES) as {
                  text,
                }, offset (firstLine + offset)
              }
                <p
                  {...style("text-muted transition-colors duration-300 aria-current:text-ink")}
                  aria-current={firstLine + offset === lyricsLine.index ? "true" : undefined}
                >
                  {text || "\u00a0"}
                </p>
              {/each}
            </div>
          {:else}
            <p {...style("line-clamp-6 mt-3 text-muted leading-6 whitespace-pre-wrap")}>
              {playback.lyrics.text}
            </p>
          {/if}
        </section>
      {/if}

      {#if playback.credits.length}
        <section {...style("mt-5 pt-5 text-left border-line border-t")}>
          <h2 {...style("font-semibold")}>
            {$t`Credits`}
          </h2>
          <div {...style("grid mt-3 gap-2 text-sm")}>
            {#each playback.credits.slice(0, 3) as credit}
              <p {...style("grid grid-cols-[minmax(0,1fr)_auto] gap-3")}>
                <a
                  {...style("truncate link")}
                  {...collectionLink(client, { kind: "artist", id: credit.artistId })}
                >
                  {credit.creditedAs ?? credit.artistName}
                </a>
                <span {...style("text-muted")}>
                  {credit.roleLabel ?? $t(creditRoleNames[credit.role])}
                </span>
              </p>
            {/each}
          </div>
        </section>
      {/if}

      <a
        {...style(
          "inline-flex mx-auto mt-6 min-h-11 px-4 items-center justify-center gap-2 text-sm font-semibold rounded-full select-none link-muted",
        )}
        href={client.href("/now-playing")}
        onclick={(event) => {
          void openFullPlayer(event);
        }}
      >
        <span {...style("icon-lucide--maximize-2")}></span>
        {$t`Open full player`}
      </a>
    </div>
  {:else}
    <div>
      <div
        {...style(
          "sticky top-[calc(4rem+var(--safe-area-top))] z-10 grid mb-5 grid-cols-2 bg-surface border-line border-b now-playing-panel-inset top-row:top-(--app-header-height)",
        )}
        role="tablist"
        aria-label={$t`Listening activity`}
      >
        <button
          {...style(
            "min-h-11 px-3 text-sm text-muted font-semibold border-transparent border-b-2 aria-selected:text-ink aria-selected:border-accent",
          )}
          type="button"
          role="tab"
          aria-selected={queueView}
          onclick={() => {
            app.player.ui.panelView = "queue";
          }}
        >
          {$t`Queue`}
        </button>
        <button
          {...style(
            "min-h-11 px-3 text-sm text-muted font-semibold border-transparent border-b-2 aria-selected:text-ink aria-selected:border-accent",
          )}
          type="button"
          role="tab"
          aria-selected={!queueView}
          onclick={() => {
            app.player.ui.panelView = "history";
          }}
        >
          {$t`Playback history`}
        </button>
      </div>

      <div {...style("now-playing-panel-bottom")}>
        {#if queueView}
          <PlaybackQueue mode="sidebar" scrollRoot={panel} />
        {:else}
          <PlaybackHistory scrollRoot={panel} />
        {/if}
      </div>
    </div>
  {/if}
</aside>

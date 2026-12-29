<script lang="ts">
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { playbackTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import NowPlayingOverview from "./NowPlayingOverview.svelte";
  import PlaybackHistory from "./PlaybackHistory.svelte";
  import PlaybackQueue from "./PlaybackQueue.svelte";
  import { trackAmbienceStyle } from "./track-ambience.ts";

  let {
    coversPage,
  }: {
    /** Whether the open panel lies over the page, which is inert then, rather than beside it. */
    coversPage: boolean;
  } = $props();

  const app = useApp();
  const playback = app.player.presentation;

  let restoreFocus: HTMLElement | null = null;
  let wasOpen = false;

  let panel = $state<HTMLElement>();

  const nowPlaying = $derived(app.player.ui.panelView === "now-playing" ? playback.current : null);
  const queueView = $derived(app.player.ui.panelView === "queue");

  function close() {
    playback.transition({ type: "collapse" });
  }

  $effect(() => {
    const open = playback.mode === "desktop-panel";
    if (open && !wasOpen) {
      restoreFocus = document.activeElement as HTMLElement | null;
      if (coversPage) {
        panel?.focus({
          preventScroll: true,
        });
      }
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

<aside
  bind:this={panel}
  {@attach scrollbar()}
  {...style(
    sidebarPanel,
    "fixed top-0 right-0 z-60 overflow-y-auto overscroll-contain w-(--queue-drawer-width) bg-surface border-line border-l scroll-pt-[calc(var(--app-header-height)+3rem)] playback-sidebar ambient-panel",
    { "playback-sidebar:data-[view=now-playing]:": playbackTransition.for("surface") },
    style.forward({
      style: playback.current ? trackAmbienceStyle(playback.current) : null,
    }),
  )}
  inert={playback.mode !== "desktop-panel" || Boolean(page.state.nowPlayingSheet)}
  tabindex="-1"
  aria-hidden={playback.mode !== "desktop-panel"}
  aria-label={nowPlaying ? $t`Now Playing overview` : $t`Queue and playback history`}
  data-inert-managed
  data-open={playback.mode === "desktop-panel"}
  data-has-player={Boolean(playback.current)}
  data-ambient={Boolean(nowPlaying)}
  data-view={app.player.ui.panelView}
>
  <header
    {...style(
      "top-0 z-10 flex items-center justify-between gap-3 playback-sidebar-header now-playing-panel-inset",
      { [sidebarPanel("data-[ambient=false]")]: "bg-surface" },
    )}
    data-title-bar-content
  >
    <strong {...style("block truncate text-sm text-accent-text title-bar-fade")}>
      {nowPlaying ? $t`Playing now` : $t`Listening activity`}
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

  {#if nowPlaying}
    <NowPlayingOverview track={nowPlaying} />
  {:else}
    <div>
      <div
        {...style(
          "sticky top-(--app-header-height) z-10 grid mb-5 grid-cols-2 bg-surface border-line border-b now-playing-panel-inset",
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

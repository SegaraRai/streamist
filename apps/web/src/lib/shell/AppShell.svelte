<script lang="ts">
  import { dev } from "$app/env";
  import { beforeNavigate, goto } from "$app/navigation";
  import { navigating, page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";
  import { fly } from "svelte/transition";

  import FixtureAccountMenu from "#fixtures/AccountMenu.svelte";
  import { fixturesEnabled } from "#fixtures/playback";
  import { isServerOlder } from "#lib/about/app-update.svelte.ts";
  import { AgentConfirmations } from "#lib/agents/agent-confirmations.svelte.ts";
  import { offerAgentTools } from "#lib/agents/agent-tools.svelte.ts";
  import AgentConfirmDialog from "#lib/agents/AgentConfirmDialog.svelte";
  import { collectionKey } from "#lib/library/collection-ref.ts";
  import type { LayoutRouteData } from "#lib/library/route-data.ts";
  import Player from "#lib/playback/Player.svelte";
  import ProfileSwitcher from "#lib/profiles/ProfileSwitcher.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { ambientPaletteStyle } from "#lib/theme/visual-palette.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import Avatar from "#lib/ui/Avatar.svelte";
  import { pageScrollbar, scrollbar } from "#lib/ui/scrollbar.ts";
  import Wordmark from "#lib/ui/Wordmark.svelte";
  import { askBeforeClosing, usesServiceWorker } from "#platform/client";
  import HistoryButtons from "#platform/HistoryButtons.svelte";

  import {
    drawerGesture,
    drawerGesture as playbackDrawerGesture,
    drawerSettleDuration,
  } from "./drawer-gesture.ts";
  import MobilePrimaryNavigation from "./MobilePrimaryNavigation.svelte";
  import { pageHeader, showsHeaderArtwork } from "./page-header.svelte";
  import {
    maximumPlaybackSidebarWidth,
    maximumSidebarWidth,
    minimumPlaybackSidebarWidth,
    minimumSidebarWidth,
    setPanelSizeCssVariable,
    type PanelSizeKey,
  } from "./panel-size.ts";
  import ResizeHandle from "./ResizeHandle.svelte";
  import { scrollLock } from "./scroll-lock.ts";
  import Shortcuts from "./Shortcuts.svelte";

  const app = useApp();
  const client = app.client;
  const currentRoute = $derived(app.client.route(page.url.pathname));

  const agentConfirmations = new AgentConfirmations();
  offerAgentTools(app, agentConfirmations);

  let {
    children,
    data,
  }: {
    children: import("svelte").Snippet;
    data: LayoutRouteData;
  } = $props();

  // Before anything below renders: the shell, its pages and its dialogs read the app state only.
  untrack(() => {
    app.seed(data);
  });

  const nativeGestureEdgeSize = 24;
  const pageHeaderTransition = (node: Element) =>
    fly(node, {
      y: -8,
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180,
    });
  let mobileNav = $state(false);
  let mobileViewport = $state(false);
  let playbackSidebarOverlay = $state(false);
  let sidebar = $state<HTMLElement>();
  let main = $state<HTMLElement>();
  // A width that is being dragged, before it is stored.
  let draggedSidebarWidth = $state<number | null>(null);
  const sidebarWidth = $derived(draggedSidebarWidth ?? app.device.values.panelSizes.sidebarWidth);
  let sidebarProgress = $state(0);
  let sidebarSettleDuration = $state(220);
  let sidebarDragging = $state(false);
  let sidebarResizing = $state(false);
  let draggedPlaybackSidebarWidth = $state<number | null>(null);
  const playbackSidebarWidth = $derived(
    draggedPlaybackSidebarWidth ?? app.device.values.panelSizes.playbackSidebarWidth,
  );
  let playbackSidebarProgress = $state(0);
  let playbackSidebarSettleDuration = $state(220);
  let playbackSidebarDragging = $state(false);
  let playbackSidebarResizing = $state(false);
  let playbackSidebarGestureSettling = false;
  let observedPlaybackSidebarOpen = false;

  const playbackRoute = $derived(currentRoute === "/now-playing");
  const compactPageHeaderVisible = $derived(Boolean(pageHeader.info && !pageHeader.sourceVisible));
  const viewer = $derived(app.user ?? data.session?.user ?? null);
  // Not before the server runs that version too; Settings offers it even so.
  const updateReady = $derived(
    app.canManageLibrary &&
      app.update.available !== null &&
      app.serverVersion !== undefined &&
      !isServerOlder(app.serverVersion, app.update.available.version),
  );
  const accountName = $derived(viewer?.displayName ?? $t`Account`);
  const links = $derived([
    { href: "/", label: $t`Home`, icon: style("icon-lucide--house") },
    { href: "/search", label: $t`Search`, icon: style("icon-lucide--search") },
    { href: "/albums", label: $t`Albums`, icon: style("icon-lucide--album") },
    { href: "/artists", label: $t`Artists`, icon: style("icon-lucide--user-round") },
    { href: "/tracks", label: $t`Tracks`, icon: style("icon-lucide--disc-3") },
    { href: "/playlists", label: $t`Playlists`, icon: style("icon-lucide--list-music") },
  ]);

  // The same colors as the page's own header, whose glow continues behind this one.
  const pageAmbience = $derived.by(() => {
    const artwork = pageHeader.info?.artwork;
    return artwork
      ? ambientPaletteStyle({
          accent: artwork.accent,
          palette: artwork.artwork?.palette,
          seed: collectionKey(artwork),
        })
      : undefined;
  });
  // At the top nothing is behind the header, which then lets the page's glow through. Its own
  // background comes in with the distance scrolled, so that no single pixel switches it.
  const HEADER_COVER_DISTANCE = 160;
  let headerCover = $state(0);

  function updateHeaderCover() {
    // A scroll lock takes the page out of the scroller, which then reports the top.
    if (document.body.style.position !== "fixed") {
      const progress = Math.min(1, Math.max(0, window.scrollY / HEADER_COVER_DISTANCE));
      // Smoothstep: neither end of the distance shows as a change of pace.
      headerCover = progress * progress * (3 - 2 * progress);
    }
  }

  function updateSidebarWidth(value: number, commit: boolean) {
    draggedSidebarWidth = commit ? null : value;
    sidebarResizing = !commit;
    storePanelSize("sidebarWidth", value, commit);
  }

  function storePanelSize(key: PanelSizeKey, value: number, commit: boolean) {
    setPanelSizeCssVariable(key, value);
    if (commit) {
      app.device.set("panelSizes", {
        ...app.device.values.panelSizes,
        [key]: value,
      });
    }
  }

  function setMobileNav(open: boolean) {
    sidebarSettleDuration = 220;
    mobileNav = open;
  }

  function updatePlaybackSidebarWidth(value: number, commit: boolean) {
    draggedPlaybackSidebarWidth = commit ? null : value;
    playbackSidebarResizing = !commit;
    storePanelSize("playbackSidebarWidth", value, commit);
  }

  function showMobilePlaybackActivity() {
    if (mobileViewport && app.player.ui.panelView === "now-playing") {
      app.player.ui.panelView = "queue";
    }
  }

  function scheduleShellPrecache(registration: ServiceWorkerRegistration): () => void {
    let idleHandle: number | null = null;
    let timeoutHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
    const send = () => registration.active?.postMessage({ type: "PRECACHE_SHELL" });
    const schedule = () => {
      if ("requestIdleCallback" in window) {
        idleHandle = window.requestIdleCallback(send, { timeout: 5_000 });
      } else {
        timeoutHandle = globalThis.setTimeout(send, 1_500);
      }
    };
    const afterLoad = () => schedule();
    if (document.readyState === "complete") {
      schedule();
    } else {
      window.addEventListener("load", afterLoad, { once: true });
    }
    navigator.serviceWorker.addEventListener("controllerchange", schedule, { once: true });
    return () => {
      window.removeEventListener("load", afterLoad);
      navigator.serviceWorker.removeEventListener("controllerchange", schedule);
      if (idleHandle !== null) {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) {
        globalThis.clearTimeout(timeoutHandle);
      }
    };
  }

  onMount(() => {
    updateHeaderCover();
    void app
      .initialise(data)
      .then(() => {
        if (!app.user) {
          void goto("/login");
        }
      })
      .catch(() => {
        // The state exposes the error in the shell; do not turn it into an
        // unhandled promise rejection.
      });

    let stopShellPrecache = () => {};
    let disposed = false;
    if (!dev && usesServiceWorker && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/service-worker.js").then(
        (registration) => {
          if (!disposed) {
            stopShellPrecache = scheduleShellPrecache(registration);
          }
        },
        () => {
          // Offline, the worker that is already installed goes on; the next page load retries.
        },
      );
    }

    const mobileQuery = matchMedia(style.media("max-shell"));
    const playbackOverlayQuery = matchMedia(style.media("max-wide-shell"));
    const updateMobileViewport = () => {
      mobileViewport = mobileQuery.matches;
    };
    const updatePlaybackSidebarOverlay = () => {
      playbackSidebarOverlay = playbackOverlayQuery.matches;
    };
    updateMobileViewport();
    updatePlaybackSidebarOverlay();
    mobileQuery.addEventListener("change", updateMobileViewport);
    playbackOverlayQuery.addEventListener("change", updatePlaybackSidebarOverlay);
    return () => {
      disposed = true;
      stopShellPrecache();
      mobileQuery.removeEventListener("change", updateMobileViewport);
      playbackOverlayQuery.removeEventListener("change", updatePlaybackSidebarOverlay);
    };
  });
  // Closing the page breaks off uploads and loses the files that wait for theirs.
  $effect(() => {
    const uploading = app.imports.isUploading;
    void askBeforeClosing(
      uploading
        ? {
            title: $t`Music is still being uploaded`,
            message: app.uploads.isStoring
              ? $t`Streamist is still reading the files you chose. If you close it now, some of them won't be imported.`
              : $t`If you close Streamist now, the upload will pause and resume the next time you open Streamist.`,
            close: $t`Close anyway`,
            stay: $t`Keep uploading`,
          }
        : null,
    );
    if (!uploading) {
      return;
    }
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
    };
  });
  $effect(() => {
    if (currentRoute) {
      setMobileNav(false);
    }
  });
  // Over the page, the playback panel would hide what one of its links leads to. Now Playing covers
  // the panel instead, and comes back to it. It closes before the page changes: the scroll lock it
  // holds puts the page back to where it was, which is not where the next one starts.
  beforeNavigate(({ from, to, shallow, willUnload }) => {
    if (!from || !to || shallow || willUnload || !playbackSidebarOverlay) {
      return;
    }
    const { pathname, search, hash } = to.url;
    const returns =
      client.route(from.url.pathname) === "/now-playing" &&
      app.player.ui.returnUrl === `${pathname}${search}${hash}`;
    if (client.route(pathname) !== "/now-playing" && !returns) {
      app.player.ui.queueOpen = false;
    }
  });
  $effect(() => {
    if (!sidebarDragging) {
      sidebarProgress = mobileNav ? 1 : 0;
    }
  });
  $effect(() => {
    if (mobileViewport) {
      showMobilePlaybackActivity();
    }
  });
  $effect(() => {
    const open = app.player.ui.queueOpen;
    if (open !== observedPlaybackSidebarOpen) {
      if (!playbackSidebarGestureSettling) {
        playbackSidebarSettleDuration = 220;
      }
      observedPlaybackSidebarOpen = open;
      playbackSidebarGestureSettling = false;
    }
    if (!playbackSidebarDragging) {
      playbackSidebarProgress = open ? 1 : 0;
    }
  });
</script>

<svelte:window onscroll={updateHeaderCover} />

<svelte:head>
  <title>Streamist</title>
  <meta name="description" content={$t`Your music library, everywhere.`} />
</svelte:head>

<div
  {@attach drawerGesture({
    enabled: mobileViewport && !playbackRoute && !app.player.ui.queueOpen,
    open: mobileNav,
    edgeSize: Number.POSITIVE_INFINITY,
    nativeEdgeSize: nativeGestureEdgeSize,
    getSize: () => sidebar?.offsetWidth ?? 0,
    onProgress: (progress, dragging) => {
      sidebarProgress = progress;
      sidebarDragging = dragging;
    },
    onSettle: (open, detail) => {
      sidebarSettleDuration = drawerSettleDuration(
        detail.progress,
        open,
        detail.velocity,
        sidebar?.offsetWidth ?? 0,
      );
      mobileNav = open;
      sidebarDragging = false;
    },
  })}
  {@attach playbackDrawerGesture({
    enabled: mobileViewport && !playbackRoute && !mobileNav,
    open: app.player.ui.queueOpen,
    side: "right",
    edgeSize: Number.POSITIVE_INFINITY,
    nativeEdgeSize: nativeGestureEdgeSize,
    getSize: () => Math.min(384, innerWidth),
    onStart: showMobilePlaybackActivity,
    onProgress: (progress, dragging) => {
      playbackSidebarProgress = progress;
      playbackSidebarDragging = dragging;
    },
    onSettle: (open, detail) => {
      playbackSidebarSettleDuration = drawerSettleDuration(
        detail.progress,
        open,
        detail.velocity,
        Math.min(384, innerWidth),
      );
      playbackSidebarGestureSettling = true;
      if (open) {
        showMobilePlaybackActivity();
      }
      app.player.ui.queueOpen = open;
      playbackSidebarDragging = false;
    },
  })}
  {@attach scrollLock(
    !playbackRoute &&
      ((mobileViewport && (mobileNav || sidebarDragging || sidebarProgress > 0)) ||
        (playbackSidebarOverlay &&
          (app.player.ui.queueOpen || playbackSidebarDragging || playbackSidebarProgress > 0))),
  )}
  {...style(
    "min-h-svh [--queue-drawer-width:var(--playback-sidebar-desktop-width)] [--sidebar-width:var(--sidebar-desktop-width)] max-shell:[--queue-drawer-width:min(24rem,100vw)] max-shell:[--sidebar-width:min(18rem,calc(100vw-3rem))]",
    {
      "--panel-motion": "var(--playback-sidebar-settle-duration, 220ms) cubic-bezier(0.2, 0, 0, 1)",
      "--sidebar-progress": sidebarProgress,
      "--sidebar-settle-duration": `${sidebarSettleDuration}ms`,
      "--playback-sidebar-progress": playbackSidebarProgress,
      "--playback-sidebar-settle-duration": `${playbackSidebarSettleDuration}ms`,
    },
  )}
  data-playback-sidebar-active={app.player.ui.queueOpen ||
    playbackSidebarDragging ||
    playbackSidebarProgress > 0}
  data-playback-sidebar-dragging={playbackSidebarDragging}
  data-has-player={Boolean(app.player.current)}
>
  <button
    {...style("fixed top-3 left-3 z-80 shadow-soft button-secondary not-focus-visible:sr-only")}
    type="button"
    hidden={playbackRoute}
    onclick={() => {
      main?.focus();
    }}
  >
    {$t`Skip to content`}
  </button>
  <button
    {...style(
      "fixed inset-0 z-60 hidden bg-black/55 backdrop-blur-xs app-sidebar-scrim max-shell:block",
    )}
    aria-label={$t`Close navigation`}
    data-active={mobileNav || sidebarDragging || sidebarProgress > 0}
    data-dragging={sidebarDragging}
    hidden={playbackRoute}
    onclick={() => {
      setMobileNav(false);
    }}
  ></button>
  <aside
    bind:this={sidebar}
    {@attach scrollbar()}
    {...style(
      "fixed inset-y-0 left-0 z-40 flex overflow-y-auto overscroll-contain w-(--sidebar-width) px-3 pt-5 pb-5 flex-col bg-sidebar border-line border-r app-sidebar",
      "max-shell:z-70 shell:data-[has-player=true]:pb-26 title-bar:pt-0",
    )}
    hidden={playbackRoute}
    inert={(mobileViewport && !mobileNav) || Boolean(page.state.nowPlayingSheet)}
    aria-hidden={mobileViewport && !mobileNav}
    data-inert-managed
    data-open={mobileNav}
    data-dragging={sidebarDragging}
    data-has-player={Boolean(app.player.current)}
  >
    <div
      {...style("flex px-2.5 pb-9 items-center justify-between gap-2 text-lg tracking-tight", {
        "title-bar:": "sticky top-0 z-1 mb-5 h-(--app-header-height) pb-0 flex-none bg-sidebar",
      })}
      data-title-bar-content
    >
      <Wordmark />
      <button
        {...style("button-icon shell:hidden")}
        aria-label={$t`Close navigation`}
        onclick={() => {
          setMobileNav(false);
        }}
      >
        <span {...style("icon-lucide--x text-2xl")}></span>
      </button>
    </div>
    <nav {...style("grid gap-1")} aria-label={$t`Main navigation`}>
      {#each links as link}
        <a
          {...style("sidebar-nav-link")}
          aria-current={currentRoute === link.href ||
          (link.href !== "/" && currentRoute.startsWith(link.href))
            ? "page"
            : undefined}
          href={client.href(link.href)}
          onclick={() => {
            setMobileNav(false);
          }}
        >
          <span {...style(link.icon, "flex-none text-[19px]")}></span>
          <span>{link.label}</span>
        </a>
      {/each}
    </nav>
    <div {...style("flex-1")}></div>
    {#if app.canManageLibrary}
      <nav {...style("grid gap-1")} aria-label={$t`Library tools`}>
        <a
          {...style("sidebar-nav-link")}
          aria-current={currentRoute.startsWith("/upload") ? "page" : undefined}
          href={client.href("/upload")}
          onclick={() => {
            setMobileNav(false);
          }}
        >
          <span {...style("icon-lucide--upload flex-none text-[19px]")}></span>
          <span>{$t`Import`}</span>
        </a>
        <a
          {...style("sidebar-nav-link")}
          aria-current={currentRoute.startsWith("/trash") ? "page" : undefined}
          href={client.href("/trash")}
          onclick={() => {
            setMobileNav(false);
          }}
        >
          <span {...style("icon-lucide--trash-2 flex-none text-[19px]")}></span>
          <span>{$t`Trash`}</span>
        </a>
        <a
          {...style("sidebar-nav-link")}
          aria-current={currentRoute.startsWith("/settings") ? "page" : undefined}
          href={client.href("/settings")}
          onclick={() => {
            setMobileNav(false);
          }}
        >
          <span {...style("icon-lucide--settings flex-none text-[19px]")}></span>
          <span>{$t`Settings`}</span>
        </a>
        {#if app.instanceOwner}
          <a
            {...style("sidebar-nav-link")}
            aria-current={currentRoute.startsWith("/instance") ? "page" : undefined}
            href={client.href("/instance")}
            onclick={() => {
              setMobileNav(false);
            }}
          >
            <span {...style("icon-lucide--users flex-none text-[19px]")}></span>
            <span>{$t`Instance`}</span>
          </a>
        {/if}
      </nav>
    {/if}
    {#if fixturesEnabled}
      <FixtureAccountMenu
        onNavigate={() => {
          setMobileNav(false);
        }}
      />
    {:else if app.activeProfile}
      <ProfileSwitcher
        onNavigate={() => {
          setMobileNav(false);
        }}
      />
    {:else}
      <div {...style("flex mt-4 px-2 pt-4 items-center gap-2.5 border-line border-t")}>
        <Avatar {...style("size-8 flex-none")} id={viewer?.id ?? "account"} />
        <strong {...style("truncate min-w-0 flex-1")}>
          {accountName}
        </strong>
      </div>
    {/if}
  </aside>
  {#if !playbackRoute}
    <ResizeHandle
      {...style(
        "fixed inset-y-0 left-[calc(var(--sidebar-width)-.25rem)] z-50 hidden w-2 outline-none cursor-col-resize before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-line before:-translate-x-1/2 before:transition-colors focus-visible:before:w-0.5 shell:block actionable:afvh:before:bg-accent",
      )}
      value={sidebarWidth}
      min={minimumSidebarWidth}
      max={maximumSidebarWidth}
      label={$t`Resize navigation`}
      onvalue={updateSidebarWidth}
    />
    {#if app.player.current}
      <!-- It slides with the panel instead of appearing at the panel's open edge at once. -->
      <ResizeHandle
        {...style(
          "fixed inset-y-0 right-[calc(var(--queue-drawer-width)-.25rem)] z-65 hidden w-2 outline-none cursor-col-resize playback-sidebar-handle before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-line before:-translate-x-1/2 before:transition-colors focus-visible:before:w-0.5 shell:block actionable:afvh:before:bg-accent",
        )}
        open={app.player.ui.queueOpen}
        value={playbackSidebarWidth}
        min={minimumPlaybackSidebarWidth}
        max={maximumPlaybackSidebarWidth}
        direction={-1}
        label={$t`Resize playback panel`}
        onvalue={updatePlaybackSidebarWidth}
      />
    {/if}
  {/if}
  <section
    {@attach pageScrollbar({
      player: Boolean(app.player.current) && !playbackRoute,
    })}
    {...style(
      "overflow-x-clip min-h-screen pb-28 bg-canvas shell-page data-[playback-sidebar-resizing=true]:transition-none data-[sidebar-resizing=true]:transition-none motion-reduce:transition-none max-shell:pb-40 shell:ml-(--sidebar-width) wide-shell:data-[queue-open=true]:mr-(--queue-drawer-width)",
    )}
    data-nav-open={mobileNav}
    data-queue-open={app.player.ui.queueOpen && Boolean(app.player.current)}
    data-sidebar-resizing={sidebarResizing}
    data-playback-sidebar-resizing={playbackSidebarResizing}
  >
    <header
      {...style(
        "sticky top-0 z-25 flex h-18 px-page-gutter items-center gap-2.5 border-transparent border-b app-header",
        "max-shell:px-4 max-sm:h-15 title-bar:h-(--app-header-height)",
        { "--header-cover": headerCover },
        style.forward({ style: pageAmbience }),
      )}
      data-app-header
      data-title-bar-content
      data-glow={pageAmbience ? "artwork" : compactPageHeaderVisible ? "plain" : "none"}
      hidden={playbackRoute}
    >
      <button
        {...style("button-icon shell:hidden")}
        aria-label={$t`Open navigation`}
        onclick={() => {
          app.player.ui.queueOpen = false;
          setMobileNav(true);
        }}
      >
        <span {...style("icon-lucide--menu text-2xl")}></span>
      </button>
      <HistoryButtons />
      {#if compactPageHeaderVisible && pageHeader.info}
        <div {...style("flex min-w-0 items-center gap-3")} transition:pageHeaderTransition>
          {#if pageHeader.info.artwork && showsHeaderArtwork(pageHeader.info.artwork)}
            <Artwork
              id={pageHeader.info.artwork.id}
              title={pageHeader.info.artwork.title}
              artwork={pageHeader.info.artwork.artwork}
              kind={pageHeader.info.artwork.kind}
              size="row"
            />
          {/if}
          <span {...style("grid min-w-0 gap-0.5")}>
            {#if pageHeader.info.eyebrow}
              <small
                {...style(
                  "truncate text-[0.6875rem] text-accent-text font-bold tracking-[0.12em] uppercase",
                  "max-sm:hidden title-bar:hidden",
                )}
              >
                {pageHeader.info.eyebrow}
              </small>
            {/if}
            <strong
              {...style(
                "line-clamp-2 text-sm leading-tight",
                "sm:text-base title-bar:line-clamp-1 title-bar:text-sm",
              )}
            >
              {pageHeader.info.title}
            </strong>
          </span>
        </div>
      {:else}
        <span {...style("absolute left-1/2 -translate-x-1/2 shell:hidden")}>
          <Wordmark />
        </span>
      {/if}
      <!-- Always takes the free space, so that what follows stays at the right edge whether the
           page's title shows here or not. Search lives in the bottom navigation on small screens. -->
      <div {...style("flex-1")}></div>
      {#if !app.online}
        <span {...style("inline-flex flex-none items-center gap-1.5 text-xs text-muted")}>
          <span {...style("icon-lucide--cloud-off text-sm")}></span>
          <span {...style("max-sm:sr-only")}>
            {$t`Offline`}
          </span>
        </span>
      {/if}
      {#if app.offline.progress}
        <a
          {...style(
            "inline-flex flex-none items-center gap-1.5 text-xs text-muted tabular-nums actionable:ah:text-accent-text",
          )}
          href={client.href("/settings#offline")}
          aria-label={$t`Saving offline: ${app.offline.progress.done} of ${app.offline.progress.total}`}
        >
          <span {...style("icon-lucide--download text-sm")} aria-hidden="true"></span>
          <span {...style("max-sm:hidden")}>
            {$t`Saving offline`}
          </span>
          {app.offline.progress.done}/{app.offline.progress.total}
        </a>
      {/if}
      {#if updateReady}
        <a
          {...style(
            "inline-flex flex-none items-center gap-1.5 text-xs text-accent-text font-semibold actionable:ah:underline",
          )}
          href={client.href("/settings#about")}
        >
          <span {...style("icon-lucide--circle-arrow-up text-sm")} aria-hidden="true"></span>
          {$t`Update available`}
        </a>
      {/if}
      {#if app.player.current}
        <button
          {...style("button-icon aria-expanded:text-accent-text shell:hidden")}
          aria-label={$t`Queue`}
          aria-expanded={app.player.ui.queueOpen}
          onclick={() => {
            setMobileNav(false);
            app.player.ui.togglePanel("queue");
          }}
        >
          <span {...style("icon-lucide--list-music text-xl")}></span>
        </button>
      {/if}
    </header>
    {#if client.waitingRequests.unavailable > 0 || client.waitingRequests.rate_limited > 0}
      <div
        {...style(
          "flex mx-page-gutter mt-3 px-4 py-3 items-center gap-3 text-muted bg-current/5 rounded-ui-sm border border-line",
        )}
        role="status"
      >
        <span {...style("icon-lucide--hourglass flex-none")} aria-hidden="true"></span>
        <span>
          {#if client.waitingRequests.unavailable > 0}
            {$t`Streamist is being updated. Waiting for it before trying again…`}
          {:else}
            {$t`Too many requests at once. Waiting a moment before trying again…`}
          {/if}
        </span>
      </div>
    {/if}
    {#if app.error}
      <div
        {...style(
          "flex mx-page-gutter mt-3 px-4 py-3 items-center gap-3 text-danger bg-danger/8 rounded-ui-sm border border-danger/25",
        )}
        role="alert"
      >
        <span {...style("min-w-0 flex-1")}>
          {typeof app.error === "string" ? app.error : $t(app.error)}
        </span>
        <button
          {...style(
            "inline-grid size-8 flex-none place-items-center rounded-full actionable:ah:bg-danger/10",
          )}
          aria-label={$t`Close`}
          onclick={() => {
            app.dismissError();
          }}
        >
          <span {...style("icon-lucide--x")}></span>
        </button>
      </div>
    {/if}
    <main bind:this={main} aria-busy={navigating.type !== null} tabindex="-1">
      {@render children()}
    </main>
  </section>
  {#if !playbackRoute}
    <Player>
      <MobilePrimaryNavigation />
    </Player>
  {/if}
  <Shortcuts panelCoversPage={playbackSidebarOverlay} />
  <AgentConfirmDialog confirmations={agentConfirmations} />
</div>

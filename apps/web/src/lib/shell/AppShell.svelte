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
  import GetAppLink from "#lib/about/GetAppLink.svelte";
  import { AgentConfirmations } from "#lib/agents/agent-confirmations.svelte.ts";
  import { offerAgentTools } from "#lib/agents/agent-tools.svelte.ts";
  import AgentConfirmDialog from "#lib/agents/AgentConfirmDialog.svelte";
  import { collectionKey } from "#lib/library/collection-ref.ts";
  import CollectionLinkMenu from "#lib/library/CollectionLinkMenu.svelte";
  import { readLinksAhead } from "#lib/library/read-ahead.ts";
  import type { LayoutRouteData } from "#lib/library/route-data.ts";
  import Player from "#lib/playback/Player.svelte";
  import { trackAmbienceStyle } from "#lib/playback/track-ambience.ts";
  import ProfileSwitcher from "#lib/profiles/ProfileSwitcher.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { accentAmbienceStyle, ambientPaletteStyle } from "#lib/theme/visual-palette.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import Avatar from "#lib/ui/Avatar.svelte";
  import DiscardChangesDialog from "#lib/ui/DiscardChangesDialog.svelte";
  import { focusWhile } from "#lib/ui/focus-isolation.ts";
  import { pageScrollbar, scrollbar } from "#lib/ui/scrollbar.ts";
  import Wordmark from "#lib/ui/Wordmark.svelte";
  import { askBeforeClosing, usesServiceWorker } from "#platform/client";
  import HistoryButtons from "#platform/HistoryButtons.svelte";

  import { DrawerMotion } from "./drawer-motion.svelte.ts";
  import DrawerScrim from "./DrawerScrim.svelte";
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

  // Scroll distance over which the header fades from transparent (showing page ambience) to opaque.
  const HEADER_COVER_DISTANCE = 160;
  // Pages with a `CollectionHero`, which draws the ambient colors behind the top of the page itself.
  const COLLECTION_ROUTE = /^\/(?:albums|artists|playlists)\/[^/]+$/;

  let {
    children,
    data,
  }: {
    children: import("svelte").Snippet;
    data: LayoutRouteData;
  } = $props();

  const app = useApp();
  const client = app.client;

  const agentConfirmations = new AgentConfirmations();
  offerAgentTools(app, agentConfirmations);

  // Seed AppState synchronously before child components render, since they read exclusively from it.
  untrack(() => {
    app.seed(data);
  });

  $effect(() =>
    readLinksAhead({
      route: (pathname) => client.route(pathname),
      read: (view) => {
        app.library.view(view).ahead();
      },
    }),
  );

  const pageHeaderTransition = (node: Element) =>
    fly(node, {
      y: -8,
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180,
    });
  const sidebarMotion = new DrawerMotion();
  const playbackSidebarMotion = new DrawerMotion();
  let mobileNav = $state(false);
  let mobileViewport = $state(false);
  let playbackSidebarOverlay = $state(false);
  let sidebar = $state<HTMLElement>();
  let main = $state<HTMLElement>();
  // Temporary sidebar width during an active resize drag before persisting.
  let draggedSidebarWidth = $state<number | null>(null);
  const sidebarWidth = $derived(draggedSidebarWidth ?? app.device.values.panelSizes.sidebarWidth);
  let sidebarResizing = $state(false);
  let draggedPlaybackSidebarWidth = $state<number | null>(null);
  const playbackSidebarWidth = $derived(
    draggedPlaybackSidebarWidth ?? app.device.values.panelSizes.playbackSidebarWidth,
  );
  let playbackSidebarResizing = $state(false);
  let headerCover = $state(0);

  const currentRoute = $derived(app.client.route(page.url.pathname));
  const playbackRoute = $derived(currentRoute === "/now-playing");
  /** Whether the navigation, as a drawer, lies over the page. */
  const navigationCoversPage = $derived(mobileViewport && mobileNav);
  const panelCoversPage = $derived(playbackSidebarOverlay && app.player.ui.queueOpen);
  const nowPlayingSheet = $derived(Boolean(page.state.nowPlayingSheet));
  /** Whether something lies over the page, which must not take the focus then. */
  const pageCovered = $derived(
    nowPlayingSheet || (!playbackRoute && (navigationCoversPage || panelCoversPage)),
  );
  const compactPageHeaderVisible = $derived(Boolean(pageHeader.info && !pageHeader.sourceVisible));
  const viewer = $derived(app.user ?? data.session?.user ?? null);
  // Only show the header update badge once the server is at least as new as the available app release.
  const updateReady = $derived(
    app.canManageLibrary &&
      app.update.available !== null &&
      app.serverVersion !== undefined &&
      !app.serverBehindUpdate,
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

  // Ambient colors of the sticky header: those of the collection that the page shows, so that they
  // continue its hero, and elsewhere those of the current track.
  let ambienceWasOfCollection = false;
  const pageAmbience = $derived.by(() => {
    const artwork = pageHeader.info?.artwork;
    const track = app.player.current;
    // Another track changes the colors under a page that stays, which must not draw the eye. Another
    // page changes them along with everything else, and then they must not lag behind.
    const slow = !artwork && Boolean(track) && !ambienceWasOfCollection;
    ambienceWasOfCollection = Boolean(artwork);
    if (artwork) {
      return {
        slow,
        style: ambientPaletteStyle({
          accent: artwork.accent,
          palette: artwork.artwork?.palette,
          seed: collectionKey(artwork),
        }),
      };
    }
    return {
      slow,
      style: track ? trackAmbienceStyle(track) : accentAmbienceStyle,
    };
  });

  function updateHeaderCover() {
    // Ignore scrollY while scroll-lock fixes the body (which resets window.scrollY to 0).
    if (document.body.style.position !== "fixed") {
      const progress = Math.min(1, Math.max(0, window.scrollY / HEADER_COVER_DISTANCE));
      // Smoothstep easing for a gradual transition at both ends of the scroll range.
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

  function updatePlaybackSidebarWidth(value: number, commit: boolean) {
    draggedPlaybackSidebarWidth = commit ? null : value;
    playbackSidebarResizing = !commit;
    storePanelSize("playbackSidebarWidth", value, commit);
  }

  /** Switches the playback panel to the queue view when swiped open from closed; preserves current tab if already open. */
  function showQueueOnSwipe() {
    if (!app.player.ui.queueOpen && app.player.ui.panelView === "now-playing") {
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
          // Ignore registration errors offline; the installed service worker continues and the next load retries.
        },
      );
    }

    const mobileQuery = matchMedia(style.media("max-shell"));
    const playbackOverlayQuery = matchMedia(style.media("max-wide-shell"));
    const updateMobileViewport = () => {
      mobileViewport = mobileQuery.matches;
      if (!mobileViewport) {
        // The sidebar must not slide away over an open playback panel when the window gets too narrow
        // for it.
        mobileNav = false;
        sidebarMotion.reset();
      }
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

  // Warn before closing while uploads are active, files are still being persisted to IndexedDB, or
  // an edit is not saved.
  $effect(() => {
    const uploading = app.imports.isUploading;
    const editing = app.unsaved.draft !== undefined;
    void askBeforeClosing(
      uploading
        ? app.files.isUploading
          ? {
              title: $t`Files are still being uploaded`,
              message: $t`If you close Streamist now, the images and attachments that are not uploaded yet won't be added.`,
              close: $t`Close anyway`,
              stay: $t`Keep uploading`,
            }
          : {
              title: $t`Music is still being uploaded`,
              message: app.uploads.isStoring
                ? $t`Streamist is still reading the files you chose. If you close it now, some of them won't be imported.`
                : $t`If you close Streamist now, the upload will pause and resume the next time you open Streamist.`,
              close: $t`Close anyway`,
              stay: $t`Keep uploading`,
            }
        : editing
          ? {
              title: $t`Discard your changes?`,
              message: $t`What you changed has not been saved.`,
              close: $t`Close anyway`,
              stay: $t`Keep editing`,
            }
          : null,
    );
    if (!uploading && !editing) {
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
      mobileNav = false;
    }
  });

  // Ask before going to another page, such as with the back button, would discard an edit. Closing
  // the page is handled above.
  beforeNavigate(({ shallow, willUnload, cancel }) => {
    const { draft } = app.unsaved;
    if (draft && !shallow && !willUnload) {
      cancel();
      draft.leave();
    }
  });

  // Load the page that a link leads to from the server if it has a newer release, as nothing else ends
  // the one that is open.
  beforeNavigate(({ type, from, to, shallow, willUnload, cancel }) => {
    if (
      type === "link" &&
      from &&
      to &&
      !shallow &&
      !willUnload &&
      from.url.pathname !== to.url.pathname &&
      app.pageOutdated &&
      app.canReload
    ) {
      cancel();
      location.assign(to.url.href);
    }
  });

  // Close the overlay playback panel before navigating away so it does not cover the destination
  // page and its scroll lock releases before the new route scrolls. Keep it open across /now-playing
  // round trips.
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
    sidebarMotion.follow(mobileNav);
  });

  $effect(() => {
    playbackSidebarMotion.follow(app.player.ui.queueOpen);
  });
</script>

<svelte:window
  onkeydown={(event) => {
    // Let Escape close menus and dialogs above the navigation first.
    if (
      event.key === "Escape" &&
      navigationCoversPage &&
      !event.defaultPrevented &&
      !document.querySelector('dialog:modal, :popover-open:not([popover="manual"])')
    ) {
      mobileNav = false;
    }
  }}
  onscroll={updateHeaderCover}
/>

<svelte:head>
  <title>Streamist</title>
</svelte:head>

<div
  {@attach sidebarMotion.gesture({
    enabled: mobileViewport && !playbackRoute && !app.player.ui.queueOpen,
    open: mobileNav,
    getSize: () => sidebar?.offsetWidth ?? 0,
    onOpenChange: (open) => {
      mobileNav = open;
    },
  })}
  {@attach playbackSidebarMotion.gesture({
    enabled: mobileViewport && !playbackRoute && !mobileNav,
    open: app.player.ui.queueOpen,
    side: "right",
    getSize: () => Math.min(384, innerWidth),
    onStart: showQueueOnSwipe,
    onOpenChange: (open) => {
      if (open) {
        showQueueOnSwipe();
      }
      app.player.ui.queueOpen = open;
    },
  })}
  {@attach scrollLock(
    !playbackRoute &&
      ((mobileViewport && sidebarMotion.visible) ||
        (playbackSidebarOverlay && playbackSidebarMotion.visible)),
  )}
  {...style(
    "min-h-svh [--queue-drawer-width:var(--playback-sidebar-desktop-width)] [--sidebar-width:var(--sidebar-desktop-width)] max-shell:[--queue-drawer-width:min(24rem,100vw)] max-shell:[--sidebar-width:min(18rem,calc(100vw-3rem))]",
    {
      "--panel-motion": "var(--playback-sidebar-settle-duration, 220ms) cubic-bezier(0.2, 0, 0, 1)",
      "--sidebar-progress": sidebarMotion.progress,
      "--sidebar-settle-duration": `${sidebarMotion.settleDuration}ms`,
      "--playback-sidebar-progress": playbackSidebarMotion.progress,
      "--playback-sidebar-settle-duration": `${playbackSidebarMotion.settleDuration}ms`,
    },
  )}
  data-has-player={Boolean(app.player.current)}
  data-playback-sidebar-dragging={playbackSidebarMotion.dragging}
>
  <button
    {...style("fixed top-3 left-3 z-80 shadow-soft button-secondary not-focus-visible:sr-only")}
    type="button"
    hidden={playbackRoute}
    inert={pageCovered}
    data-inert-managed
    onclick={() => {
      main?.focus();
    }}
  >
    {$t`Skip to content`}
  </button>
  <DrawerScrim
    {...style("z-60 max-shell:block")}
    motion={sidebarMotion}
    label={$t`Close navigation`}
    hidden={playbackRoute}
    onclose={() => {
      mobileNav = false;
    }}
  />
  <aside
    bind:this={sidebar}
    {@attach focusWhile(navigationCoversPage)}
    {...style(
      "fixed inset-y-0 left-0 z-40 flex w-(--sidebar-width) px-3 pb-5 flex-col bg-sidebar border-line border-r app-sidebar",
      "max-shell:z-70 shell:data-[has-player=true]:pb-26",
    )}
    hidden={playbackRoute}
    tabindex="-1"
    inert={(mobileViewport && !mobileNav) || panelCoversPage || nowPlayingSheet}
    aria-hidden={mobileViewport && !mobileNav}
    data-inert-managed
    data-open={mobileNav}
    data-dragging={sidebarMotion.dragging}
    data-has-player={Boolean(app.player.current)}
  >
    <div
      {...style(
        "flex h-(--app-header-height) px-2.5 pt-(--safe-area-top) flex-none items-center justify-between gap-2 text-lg tracking-tight title-bar-fade",
      )}
      data-title-bar-content
    >
      <!-- The letters sit low beside the mark. In the title bar, where they are in a row with the
           window's buttons, the logo is a little higher to make up for it. -->
      <span {...style("title-bar:-translate-y-px")}>
        <Wordmark />
      </span>
      <button
        {...style("button-icon shell:hidden")}
        aria-label={$t`Close navigation`}
        onclick={() => {
          mobileNav = false;
        }}
      >
        <span {...style("icon-lucide--x text-2xl")}></span>
      </button>
    </div>
    <!-- Only the links scroll in a low window, so that the profile switcher stays above the player. -->
    <div
      {@attach scrollbar()}
      {...style(
        "flex overflow-y-auto overscroll-contain -mx-3 min-h-0 px-3 pt-5 pb-4 flex-1 flex-col",
      )}
    >
      <nav {...style("grid gap-1")} aria-label={$t`Main navigation`}>
        {#each links as link}
          <a
            {...style("sidebar-nav-link")}
            aria-current={
              currentRoute === link.href ||
              (link.href !== "/" && currentRoute.startsWith(link.href))
                ? "page"
                : undefined
            }
            href={client.href(link.href)}
            onclick={() => {
              mobileNav = false;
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
          <GetAppLink
            onNavigate={() => {
              mobileNav = false;
            }}
          />
          <a
            {...style("sidebar-nav-link")}
            aria-current={currentRoute.startsWith("/upload") ? "page" : undefined}
            href={client.href("/upload")}
            onclick={() => {
              mobileNav = false;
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
              mobileNav = false;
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
              mobileNav = false;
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
                mobileNav = false;
              }}
            >
              <span {...style("icon-lucide--users flex-none text-[19px]")}></span>
              <span>{$t`Instance`}</span>
            </a>
          {/if}
        </nav>
      {/if}
    </div>
    {#if fixturesEnabled}
      <FixtureAccountMenu
        onNavigate={() => {
          mobileNav = false;
        }}
      />
    {:else if app.activeProfile}
      <ProfileSwitcher
        onNavigate={() => {
          mobileNav = false;
        }}
      />
    {:else}
      <div {...style("flex px-2 pt-4 items-center gap-2.5 border-line border-t")}>
        <Avatar {...style("size-8 flex-none")} id={viewer?.id ?? "account"} />
        <strong {...style("truncate min-w-0 flex-1")}>
          {accountName}
        </strong>
      </div>
    {/if}
  </aside>
  {#if !playbackRoute}
    {#if !panelCoversPage}
      <ResizeHandle
        {...style(
          "fixed inset-y-0 left-[calc(var(--sidebar-width)-.25rem)] z-50 hidden shell:block",
        )}
        value={sidebarWidth}
        min={minimumSidebarWidth}
        max={maximumSidebarWidth}
        label={$t`Resize navigation`}
        onvalue={updateSidebarWidth}
      />
    {/if}
    {#if app.player.current}
      <!-- Slide the resize handle with the playback panel rather than snapping it to the open edge. -->
      <ResizeHandle
        {...style(
          "fixed inset-y-0 right-[calc(var(--queue-drawer-width)-.25rem)] z-65 hidden playback-sidebar-handle shell:block",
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
      "relative overflow-x-clip min-h-screen pb-28 bg-canvas shell-page data-[playback-sidebar-resizing=true]:transition-none data-[sidebar-resizing=true]:transition-none motion-reduce:transition-none max-shell:pb-40 shell:ml-(--sidebar-width) wide-shell:data-[queue-open=true]:mr-(--queue-drawer-width)",
    )}
    inert={pageCovered}
    data-inert-managed
    data-nav-open={mobileNav}
    data-queue-open={app.player.ui.queueOpen && Boolean(app.player.current)}
    data-sidebar-resizing={sidebarResizing}
    data-playback-sidebar-resizing={playbackSidebarResizing}
  >
    {#if !playbackRoute && !COLLECTION_ROUTE.test(currentRoute)}
      <!-- What follows in the page is positioned, so that it is above this. -->
      <div
        {...style("page-glow", style.forward({ style: pageAmbience.style }))}
        aria-hidden="true"
        data-ambience-slow={pageAmbience.slow}
      ></div>
    {/if}
    <header
      {...style(
        "sticky top-0 z-25 flex h-(--app-header-height) px-page-gutter items-center gap-2.5 app-header",
        "max-shell:px-4",
        { "--header-cover": headerCover },
        style.forward({ style: pageAmbience.style }),
      )}
      hidden={playbackRoute}
      data-ambience-slow={pageAmbience.slow}
      data-app-header
      data-title-bar-content
    >
      <!-- The buttons and the title look low in the title bar when they are exactly centered, so there
           they are 1px higher, as the logo is. -->
      <button
        {...style("button-icon title-bar-button-colors shell:hidden title-bar:-translate-y-px")}
        aria-label={$t`Open navigation`}
        onclick={() => {
          app.player.ui.queueOpen = false;
          mobileNav = true;
        }}
      >
        <span {...style("icon-lucide--menu text-2xl")}></span>
      </button>
      <HistoryButtons />
      {#if compactPageHeaderVisible && pageHeader.info}
        <div
          {...style("flex min-w-0 items-center gap-3 title-bar-fade title-bar:-translate-y-px")}
          transition:pageHeaderTransition
        >
          {#if pageHeader.info.artwork && showsHeaderArtwork(pageHeader.info.artwork)}
            <Artwork
              id={pageHeader.info.artwork.id}
              title={pageHeader.info.artwork.title}
              artwork={pageHeader.info.artwork.artwork}
              kind={pageHeader.info.artwork.kind}
              size="row"
            />
          {/if}
          <strong {...style("line-clamp-2 min-w-0 text-base leading-tight split:line-clamp-1")}>
            {pageHeader.info.title}
          </strong>
        </div>
      {:else}
        <span
          {...style(
            "absolute left-1/2 -translate-x-1/2 title-bar-fade shell:hidden title-bar:-translate-y-px",
          )}
        >
          <Wordmark />
        </span>
      {/if}
      <!-- Flex spacer keeping status indicators right-aligned regardless of whether the compact title is shown. -->
      <div {...style("flex-1")}></div>
      {#if !app.online}
        <span
          {...style(
            "inline-flex flex-none items-center gap-1.5 text-xs text-muted title-bar-fade-status",
          )}
        >
          <span {...style("icon-lucide--cloud-off text-sm")}></span>
          <span {...style("max-split:sr-only")}>
            {$t`Offline`}
          </span>
        </span>
      {/if}
      {#if app.offline.progress}
        <a
          {...style(
            "inline-flex flex-none items-center gap-1.5 text-xs text-muted tabular-nums title-bar-fade-status actionable:ah:text-accent-text",
          )}
          href={client.href("/settings#offline")}
          aria-label={$t`Saving offline: ${app.offline.progress.done} of ${app.offline.progress.total}`}
        >
          <span {...style("icon-lucide--download text-sm")} aria-hidden="true"></span>
          <span {...style("max-split:hidden")}>
            {$t`Saving offline`}
          </span>
          {app.offline.progress.done}/{app.offline.progress.total}
        </a>
      {/if}
      <!-- The settings tell what reloading the page would stop, or has to wait for. -->
      {#if updateReady || (app.pageOutdated && !app.canReload)}
        <a
          {...style(
            "inline-flex flex-none items-center gap-1.5 text-xs text-accent-text font-semibold title-bar-fade-status max-shell:button-icon-shape max-shell:actionable:ah:bg-hover shell:actionable:ah:underline",
          )}
          href={client.href("/settings#about")}
          aria-label={$t`Update available`}
          data-tooltip={mobileViewport ? $t`Update available` : ""}
        >
          <span
            {...style("icon-lucide--circle-arrow-up text-sm max-shell:text-xl")}
            aria-hidden="true"
          ></span>
          <!-- Below the shell breakpoint the wordmark is centered in the header, so only the icon fits. -->
          <span {...style("max-shell:hidden")}>
            {$t`Update available`}
          </span>
        </a>
      {:else if app.pageOutdated}
        <button
          {...style(
            "inline-flex flex-none items-center gap-1.5 text-xs text-accent-text font-semibold title-bar-fade-status max-shell:button-icon-shape max-shell:actionable:ah:bg-hover shell:actionable:ah:underline",
          )}
          type="button"
          aria-label={$t`Reload to update`}
          data-tooltip={mobileViewport ? $t`Reload to update` : ""}
          onclick={() => {
            location.reload();
          }}
        >
          <span
            {...style("icon-lucide--circle-arrow-up text-sm max-shell:text-xl")}
            aria-hidden="true"
          ></span>
          <span {...style("max-shell:hidden")}>
            {$t`Reload to update`}
          </span>
        </button>
      {/if}
      {#if app.player.current}
        <button
          {...style(
            "button-icon title-bar-button-colors aria-expanded:text-accent-text shell:hidden title-bar:-translate-y-px",
          )}
          aria-label={$t`Queue`}
          aria-expanded={app.player.ui.queueOpen}
          onclick={() => {
            mobileNav = false;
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
          "relative flex mx-page-gutter mt-3 px-4 py-3 items-center gap-3 text-muted bg-current/5 rounded-ui-sm border border-line",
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
          "relative flex mx-page-gutter mt-3 px-4 py-3 items-center gap-3 text-danger bg-danger/8 rounded-ui-sm border border-danger/25",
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
    <main
      bind:this={main}
      {...style("relative")}
      aria-busy={navigating.type !== null}
      tabindex="-1"
    >
      {@render children()}
    </main>
  </section>
  <DrawerScrim
    {...style("z-55 max-wide-shell:block")}
    motion={playbackSidebarMotion}
    label={$t`Close sidebar`}
    hidden={playbackRoute}
    onclose={() => {
      app.player.ui.queueOpen = false;
    }}
  />
  {#if !playbackRoute}
    <Player panelCoversPage={playbackSidebarOverlay}>
      <MobilePrimaryNavigation />
    </Player>
  {/if}
  <Shortcuts panelCoversPage={playbackSidebarOverlay} />
  <AgentConfirmDialog confirmations={agentConfirmations} />
  <CollectionLinkMenu />
  <!-- Last, as it opens above the edit dialogs; see `closeMenuOrDialog`. -->
  <DiscardChangesDialog unsaved={app.unsaved} />
</div>

<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import { focusSearchField } from "#lib/search/search-field.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { openActionMenuFrom } from "#lib/ui/context-menu.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  import { shortcutFor, type Shortcut } from "./shortcuts.ts";

  const SEEK_SECONDS = 5;
  const VOLUME_STEP = 0.05;

  let {
    panelCoversPage,
  }: {
    /** Whether the playback sidebar renders as an overlay over the page rather than docked beside it. */
    panelCoversPage: boolean;
  } = $props();

  const app = useApp();
  const client = app.client;
  const playback = app.player.presentation;

  let dialog = $state<HTMLDialogElement>();

  // Element focused via pointer click; allows Space to toggle playback instead of re-clicking it,
  // while preserving Space activation for keyboard-focused buttons.
  let pointerFocus: EventTarget | null = null;

  $effect(() => {
    if (app.shortcuts.listOpen) {
      dialog?.showModal();
    }
  });

  $effect(() => {
    const element = dialog;
    const closed = () => {
      app.shortcuts.listOpen = false;
    };
    element?.addEventListener("close", closed);
    return () => {
      element?.removeEventListener("close", closed);
    };
  });

  function keyDown(event: KeyboardEvent) {
    const { target } = event;
    const shortcut = shortcutFor(event);
    if (
      !shortcut ||
      !app.shortcuts.enabled ||
      event.defaultPrevented ||
      event.isComposing ||
      (target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, select, textarea"))) ||
      (event.key === " " &&
        target !== pointerFocus &&
        target instanceof Element &&
        target.matches("button, summary, [role=button]")) ||
      // Ignore shortcuts while a modal dialog or auto popover menu is open (ignore manual popovers/tooltips).
      document.querySelector('dialog:modal, :popover-open:not([popover="manual"])')
    ) {
      return;
    }
    if (run(shortcut)) {
      event.preventDefault();
    }
  }

  /** Executes `shortcut` if applicable in the current view; returns whether it was handled. */
  function run(shortcut: Shortcut): boolean {
    if (shortcut === "help") {
      app.shortcuts.listOpen = true;
      return true;
    }
    if (shortcut === "search") {
      void openSearch();
      return true;
    }
    if (shortcut === "menu") {
      return openFocusedMenu();
    }
    if (!playback.current) {
      return false;
    }
    switch (shortcut) {
      case "toggle-playback":
        void playback.toggle();
        break;
      case "previous":
        void playback.playPrevious();
        break;
      case "next":
        void playback.playNext();
        break;
      case "seek-back":
        seekBy(-SEEK_SECONDS);
        break;
      case "seek-forward":
        seekBy(SEEK_SECONDS);
        break;
      case "volume-up":
        changeVolume(VOLUME_STEP);
        break;
      case "volume-down":
        changeVolume(-VOLUME_STEP);
        break;
      case "toggle-mute":
        app.player.toggleMute();
        break;
      case "toggle-shuffle":
        playback.toggleShuffle();
        break;
      case "cycle-repeat":
        playback.cycleRepeat();
        break;
      case "full-player":
        if (app.player.ui.dismissFullPlayer) {
          app.player.ui.dismissFullPlayer();
        } else if (app.player.ui.openFullPlayer) {
          app.player.ui.openFullPlayer();
        } else {
          return false;
        }
        break;
      case "lyrics":
        // Inside the full player, L only toggles lyrics; closing the full player uses F or Escape.
        if (app.player.ui.toggleFullPlayerLyrics) {
          app.player.ui.toggleFullPlayerLyrics();
        } else if (app.player.ui.openFullPlayer && playback.lyrics) {
          app.player.ui.openFullPlayer("lyrics");
        } else {
          return false;
        }
        break;
      case "now-playing":
      case "queue":
        // Disable sidebar panel toggles while Now Playing covers the viewport.
        if (client.route(page.url.pathname) === "/now-playing" || page.state.nowPlayingSheet) {
          return false;
        }
        app.player.ui.togglePanel(shortcut);
        break;
    }
    return true;
  }

  /**
   * Opens the action menu associated with the currently focused item (e.g. a track row or card),
   * mirroring the context-menu key behavior.
   */
  function openFocusedMenu(): boolean {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || focused === document.body) {
      return false;
    }
    for (let scope: HTMLElement | null = focused; scope; scope = scope.parentElement) {
      if (scope.matches("main, body, [role=list], [role=grid], table, tbody")) {
        return false;
      }
      const menu = scope.matches("[data-action-menu]")
        ? scope
        : (scope.querySelector('[data-action-menu="default"]') ??
          scope.querySelector("[data-action-menu]"));
      if (menu) {
        const trigger = menu.matches('[data-action-menu="default"]')
          ? menu.querySelector<HTMLButtonElement>(":scope > button[popovertarget]")
          : null;
        if (trigger) {
          trigger.click();
        } else {
          openActionMenuFrom(menu, focused);
        }
        return true;
      }
      // Collection grid cards share a single lazy-rendered menu triggered via `[data-card-menu]`.
      const cardMenu = scope.querySelector<HTMLElement>("[data-card-menu]");
      if (cardMenu) {
        cardMenu.click();
        return true;
      }
    }
    return false;
  }

  function seekBy(seconds: number) {
    playback.seek(
      Math.min(playback.durationSeconds, Math.max(0, playback.positionSeconds + seconds)),
    );
  }

  function changeVolume(change: number) {
    // Round to two decimal places so repeated steps reach exact 0 and 1 endpoints.
    const volume = Math.round((playback.volume + change) * 100) / 100;
    playback.setVolume(Math.min(1, Math.max(0, volume)));
  }

  async function openSearch() {
    if (panelCoversPage && app.player.ui.queueOpen) {
      app.player.ui.queueOpen = false;
      // Wait for panel close focus restoration before focusing the search input.
      await tick();
    }
    if (client.route(page.url.pathname) !== "/search") {
      await goto(client.href("/search"));
    }
    const field = document.querySelector<HTMLInputElement>("[data-search-input]");
    if (field) {
      focusSearchField(field);
    }
  }

  /** True in the Windows native app (where Alt+Enter also toggles fullscreen); evaluated when open. */
  const inWindowsApp = $derived(
    app.shortcuts.listOpen && document.documentElement.dataset.titleBar !== undefined,
  );

  const groups = $derived([
    {
      title: $t`Playback`,
      entries: [
        {
          keys: [[$t`Space`]],
          label: $t`Play or pause`,
        },
        {
          keys: [["P"], ["N"]],
          label: $t`Previous or next track`,
        },
        {
          keys: [
            ["Shift", "←"],
            ["Shift", "→"],
          ],
          label: $t`Back or forward 5 seconds`,
        },
        {
          keys: [
            ["Shift", "↑"],
            ["Shift", "↓"],
          ],
          label: $t`Volume up or down`,
        },
        {
          keys: [["M"]],
          label: $t`Mute`,
        },
        {
          keys: [["S"]],
          label: $t`Shuffle`,
        },
        {
          keys: [["R"]],
          label: $t`Repeat`,
        },
      ],
    },
    {
      title: $t`View`,
      entries: [
        {
          keys: [["/"]],
          label: $t`Search`,
        },
        {
          keys: [["I"]],
          label: $t`Now Playing`,
        },
        {
          keys: [["F"]],
          label: $t`Open or close the full player`,
        },
        {
          keys: [["L"]],
          label: $t`Show or hide lyrics`,
        },
        {
          keys: [["Q"]],
          label: $t`Queue`,
        },
        {
          keys: [["."]],
          label: $t`Open the menu of what has the focus`,
        },
        ...(inWindowsApp
          ? [
              {
                keys: [["F11"], ["Alt", "Enter"]],
                label: $t`Full screen`,
              },
            ]
          : []),
        {
          keys: [["?"]],
          label: $t`Show this list`,
        },
      ],
    },
    {
      title: $t`Lists and menus`,
      entries: [
        {
          keys: [["↑"], ["↓"], ["←"], ["→"]],
          label: $t`Move between items`,
        },
        {
          keys: [["Home"], ["End"]],
          label: $t`First or last item`,
        },
        {
          keys: [["Shift", "Enter"]],
          label: $t`Play an album, artist, or playlist instead of opening it`,
        },
        {
          keys: [["Esc"]],
          label: $t`Close`,
        },
        {
          keys: [["Esc"]],
          label: $t`On the search page, clear the search, then go back`,
        },
      ],
    },
  ]);
</script>

<svelte:window
  onkeydown={keyDown}
  onfocusin={({ target }) => {
    pointerFocus = target instanceof Element && !target.matches(":focus-visible") ? target : null;
  }}
/>

<ModalDialog bind:element={dialog} labelledby="shortcuts-title">
  <div {...style("modal-form")}>
    <ModalHeader id="shortcuts-title">
      {$t`Keyboard shortcuts`}
    </ModalHeader>
    {#each groups as group}
      <section>
        <h3 {...style("mb-1 text-sm text-muted font-semibold")}>
          {group.title}
        </h3>
        <dl>
          {#each group.entries as entry}
            <div {...style("flex min-h-9 items-center justify-between gap-4")}>
              <dt>
                {entry.label}
              </dt>
              <dd {...style("flex m-0 flex-none items-center gap-2")}>
                {#each entry.keys as keys}
                  <span {...style("flex items-center gap-1")}>
                    {#each keys as key}
                      <kbd
                        {...style(
                          "min-w-6 px-1.5 py-0.5 text-center text-xs bg-raised rounded-ui-sm border border-line",
                        )}
                      >
                        {key}
                      </kbd>
                    {/each}
                  </span>
                {/each}
              </dd>
            </div>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
</ModalDialog>

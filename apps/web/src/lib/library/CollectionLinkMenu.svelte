<script lang="ts">
  import { onNavigate } from "$app/navigation";
  import type { Collection } from "@streamist/client";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import { linkedCollection } from "#lib/library/collection-ref.ts";
  import { Loaded } from "#lib/loading/loaded.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import {
    isOverSelection,
    isPointerContextMenu,
    openActionMenuAt,
    openActionMenuFrom,
    wantsBrowserMenu,
  } from "#lib/ui/context-menu.ts";

  import CollectionActions from "./CollectionActions.svelte";

  const app = useApp();

  // One menu serves every album and artist link in the app, retargeted on right-click.
  let collection = $state.raw<Collection>();
  let source = $state.raw<HTMLElement>();
  let menuOpen = $state(false);
  let dialogOpen = $state(false);
  let home = $state<HTMLElement>();
  let menuHost = $state<HTMLElement>();
  /** Dialog around the link. It makes everything outside it inert, so the menu moves inside. */
  let dialog = $state.raw<Element | null>(null);

  /** Collection from the most recent click, superseding any in-flight lookups. */
  const looked = new Loaded<Collection | null>();

  // Listens in the capture phase so a link's menu takes precedence over that of its row or card.
  function oncontextmenu(event: MouseEvent) {
    looked.clear();
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-collection-link]")
        : null;
    if (
      !link ||
      !isPointerContextMenu(event) ||
      wantsBrowserMenu(event) ||
      isOverSelection(event)
    ) {
      return;
    }
    const ref = linkedCollection(link.dataset.collectionLink);
    if (!ref) {
      return;
    }
    const known = app.library.collectionById(ref.kind, ref.id);
    if (!known && !app.library.remote) {
      return;
    }
    event.preventDefault();
    if (known) {
      void show(known, link, event);
      return;
    }
    void looked.load(async () => (await app.library.findCollection(ref.kind, ref.id)) ?? null, {
      done: (found) => {
        if (found && link.isConnected) {
          void show(found, link, event);
        }
      },
    });
  }

  /** Opens the context menu for the linked collection. */
  async function show(target: Collection, link: HTMLElement, event: MouseEvent) {
    collection = target;
    source = link;
    dialog = link.closest("dialog, [role=dialog]");
    await tick();
    const menu = menuHost?.querySelector("[data-action-menu]");
    if (!menu) {
      return;
    }
    // The context menu key and Shift+F10 anchor the menu to the link rather than the pointer.
    if (event.button === 2) {
      openActionMenuAt(menu, event);
    } else {
      openActionMenuFrom(menu, link);
    }
  }

  // Keep the link looking hovered while its menu, or a dialog opened from it, is open.
  $effect(() => {
    const link = source;
    if (!link || !(menuOpen || dialogOpen)) {
      return;
    }
    link.dataset.linkMenu = "";
    return () => {
      delete link.dataset.linkMenu;
    };
  });

  // A dialog that outlives the page, such as a queued track's details, would cover the page that a
  // menu item leads to.
  onNavigate(() => {
    if (dialog instanceof HTMLDialogElement) {
      dialog.close();
    }
  });
</script>

<svelte:window oncontextmenucapture={oncontextmenu} />

<div bind:this={home} {...style("contents")}>
  <div
    bind:this={menuHost}
    {@attach (node) => {
      (dialog ?? home)?.append(node);
    }}
    {...style("absolute")}
    ontogglecapture={(event) => {
      if (event.target instanceof Element && event.target.matches("[data-action-popover]")) {
        menuOpen = event.newState === "open";
      } else if (event.target instanceof HTMLDialogElement) {
        dialogOpen = event.newState === "open";
      }
    }}
  >
    {#if collection}
      <CollectionActions {collection} context="link" contextMenu />
    {/if}
  </div>
</div>

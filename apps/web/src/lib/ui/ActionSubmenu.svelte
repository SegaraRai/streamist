<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import { flushSync, onDestroy, type Snippet } from "svelte";

  import { menuSheet, showsMenuSheets } from "#lib/ui/menu-sheet.ts";
  import { menuPopover } from "#lib/ui/popover.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import { useMenuSubject } from "./menu-sheet-subject.ts";
  import MenuSheetHeader from "./MenuSheetHeader.svelte";

  let {
    id,
    label,
    icon,
    shortcut,
    disabled = false,
    children,
  }: {
    id: string;
    label: string;
    icon: StyleProps;
    /** Single-key shortcut that opens this submenu while the parent menu is open. */
    shortcut?: string;
    /** True when the submenu has no selectable options. */
    disabled?: boolean;
    children: Snippet;
  } = $props();

  const subject = useMenuSubject();

  let button = $state<HTMLButtonElement>();
  let popover = $state<HTMLElement>();
  // Keep the parent menu item highlighted while its submenu is open.
  let open = $state(false);
  let sheet = $state(false);
  // Lazily mount submenu contents on first open, matching ActionMenu.
  let drawn = $state(false);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let openedByHover = false;

  // Open on mouse hover after a brief delay; delay closing on leave so the pointer can cross the
  // gap between the parent menu and submenu.
  function hover(event: PointerEvent, entering: boolean) {
    if (event.pointerType !== "mouse" || disabled) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        if (!entering) {
          popover?.hidePopover();
        } else if (button?.isConnected && !popover?.matches(":popover-open")) {
          openedByHover = true;
          popover?.showPopover({
            source: button,
          });
        }
      },
      entering ? 80 : 220,
    );
  }

  onDestroy(() => {
    clearTimeout(timer);
  });

  const trigger = style.ref("trigger");
</script>

<div
  {...style(style.anchorScope([trigger]), "relative")}
  role="presentation"
  onpointerenter={(event) => {
    hover(event, true);
  }}
  onpointerleave={(event) => {
    hover(event, false);
  }}
>
  <button
    bind:this={button}
    {...style(trigger, trigger.asAnchor(), "w-full action-menu-item aria-expanded:bg-hover")}
    type="button"
    {disabled}
    popovertarget={id}
    aria-expanded={open}
    aria-keyshortcuts={shortcut}
    data-submenu-trigger
    onclick={(event) => {
      // Prevent clicking a hover-opened submenu trigger from immediately toggling it closed.
      if (openedByHover && popover?.matches(":popover-open")) {
        event.preventDefault();
      }
      openedByHover = false;
    }}
  >
    <span {...style(style.forward(icon))}></span>
    <span {...style("truncate min-w-0 flex-1")}>
      {label}
    </span>
    <span {...style("flex action-menu-chevron")}>
      <span {...style("icon-lucide--chevron-right")}></span>
    </span>
  </button>
  <div
    bind:this={popover}
    {@attach menuPopover}
    {@attach menuSheet}
    {...style(
      trigger.positionAnchor(),
      "fixed z-40 flex flex-col text-ink not-[:popover-open]:hidden backdrop:bg-transparent",
      sheet
        ? "action-menu-sheet"
        : "inset-auto mx-1.5 -mt-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 bg-raised rounded-ui-md border border-line shadow-soft [position-area:span-block-end_inline-end] action-menu-flip",
    )}
    {id}
    popover="auto"
    aria-label={label}
    onbeforetoggle={(event) => {
      if (event.target === event.currentTarget && event.newState === "open") {
        flushSync(() => {
          sheet = showsMenuSheets();
          drawn = true;
        });
      }
    }}
    ontoggle={(event) => {
      if (event.target === event.currentTarget) {
        open = event.newState === "open";
      }
    }}
  >
    {#if drawn}
      <div
        {@attach scrollbar()}
        {...style(
          "grid overflow-y-auto overscroll-contain min-h-0 grid-cols-[minmax(0,1fr)]",
          sheet ? "action-menu-sheet-panel" : "p-1.5",
        )}
        data-menu-panel
      >
        {#if sheet}
          <MenuSheetHeader subject={subject()} />
          <!-- Returns to the sheet of the parent menu, which makes room for this one. -->
          <button
            {...style("mb-2 font-semibold border-line border-b action-menu-item")}
            type="button"
            popovertarget={id}
            popovertargetaction="hide"
          >
            <span {...style("icon-lucide--chevron-left")}></span>
            {label}
          </button>
        {/if}
        {@render children()}
      </div>
    {/if}
  </div>
</div>

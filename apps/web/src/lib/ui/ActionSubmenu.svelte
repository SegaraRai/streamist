<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import { onDestroy, type Snippet } from "svelte";

  import { menuPopover } from "#lib/ui/popover.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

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
    /** The key that opens the submenu while the parent menu is open. */
    shortcut?: string;
    /** Set when there is nothing in it to choose. */
    disabled?: boolean;
    children: Snippet;
  } = $props();

  const trigger = style.ref("trigger");

  let button = $state<HTMLButtonElement>();
  let popover = $state<HTMLElement>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let openedByHover = false;
  // The parent item stays highlighted while its submenu is open, to show where it came from.
  let open = $state(false);

  // A mouse opens the submenu by resting on it. Leaving waits a moment, so that the pointer can
  // cross the gap between the two menus.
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
          popover?.showPopover({ source: button });
        }
      },
      entering ? 80 : 220,
    );
  }

  onDestroy(() => {
    clearTimeout(timer);
  });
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
      // A click on what hovering just opened must not toggle it shut.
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
    <span {...style("flex justify-center action-menu-chevron")}>
      <span {...style("icon-lucide--chevron-right")}></span>
    </span>
  </button>
  <div
    bind:this={popover}
    {@attach menuPopover}
    {@attach scrollbar()}
    {...style(
      trigger.positionAnchor(),
      "fixed inset-auto z-40 grid overflow-y-auto overscroll-contain mx-1.5 -mt-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 p-1.5 text-ink bg-raised rounded-ui-md border border-line shadow-soft",
      "[position-area:span-block-end_inline-end] action-menu-flip not-[:popover-open]:hidden backdrop:bg-transparent",
    )}
    {id}
    popover="auto"
    aria-label={label}
    ontoggle={(event) => {
      if (event.target === event.currentTarget) {
        open = event.newState === "open";
      }
    }}
  >
    {@render children()}
  </div>
</div>

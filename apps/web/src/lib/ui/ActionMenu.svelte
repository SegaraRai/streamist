<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import { tick, type Snippet } from "svelte";

  import { onActionMenuOpen, type MenuPoint } from "#lib/ui/context-menu.ts";
  import { menuPopover } from "#lib/ui/popover.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  let {
    id,
    label,
    defaultMenu = false,
    bordered = false,
    plain = false,
    fillsRow = false,
    placement = "below",
    triggerStyle,
    trigger,
    children,
  }: {
    id: string;
    label: string;
    defaultMenu?: boolean;
    bordered?: boolean;
    /** Never gives the button a background, for rows that highlight as a whole. */
    plain?: boolean;
    /**
     * For the button at the end of a row: on a touch screen it takes taps over the row's whole
     * height and the space around it, where missing it would play the track.
     */
    fillsRow?: boolean;
    /** Where the menu opens; a trigger at the bottom of the screen opens it above. */
    placement?: "below" | "above";
    triggerStyle?: StyleProps;
    /** Without one, the menu has no button and opens only at the pointer. */
    trigger?: Snippet;
    children: Snippet;
  } = $props();

  const menuButton = style.ref("menu-button");

  const menu = style.ref("menu");

  let popover = $state<HTMLElement>();
  // Set while the menu is open at the pointer rather than at its button.
  let point = $state<MenuPoint | null>(null);
  // Set while a right click opened the menu, which is then not the button's.
  let atPointer = $state(false);
  let open = $state(false);

  // Scrolling what the menu belongs to closes it, as the browser's own menus do. The menu and its
  // submenus may scroll themselves.
  $effect(() => {
    if (!open) {
      return;
    }
    const close = ({ target }: Event) => {
      if (popover && target !== popover && target instanceof Node && target.contains(popover)) {
        popover.hidePopover();
      }
    };
    addEventListener("scroll", close, { capture: true, passive: true });
    return () => {
      removeEventListener("scroll", close, { capture: true });
    };
  });

  async function openAt({ x, y, source }: MenuPoint) {
    if (!popover) {
      return;
    }
    popover.hidePopover();
    point = {
      x,
      y,
    };
    atPointer = !source;
    await tick();
    popover.showPopover(source ? { source } : undefined);
    const margin = 8;
    const { width, height } = popover.getBoundingClientRect();
    // Flips to the other side of the pointer rather than sliding, so that a corner stays on it.
    const place = (start: number, size: number, available: number) => {
      if (start + size + margin <= available) {
        return start;
      }
      return start - size >= margin ? start - size : Math.max(margin, available - size - margin);
    };
    point = {
      x: place(x, width, innerWidth),
      y: place(y, height, innerHeight),
    };
  }
</script>

<div
  {@attach onActionMenuOpen((target) => {
    void openAt(target);
  })}
  {...style(
    menu,
    style.anchorScope([menuButton]),
    "relative flex-none",
    fillsRow && "touch:flex touch:items-center touch:self-stretch",
  )}
  data-action-menu={defaultMenu ? "default" : ""}
>
  {#if trigger}
    <button
      {...style(
        menuButton,
        menuButton.asAnchor(),
        plain
          ? "text-muted bg-transparent button-icon-shape actionable:ah:text-ink"
          : "button-icon data-[bordered=true]:border data-[bordered=true]:border-line data-[bordered=true]:button-size-md",
        fillsRow &&
          "touch:before:absolute touch:before:inset-y-0 touch:before:-right-2 touch:before:-left-3",
        {
          [menu("has-[>[popover]:popover-open]")]: plain
            ? "text-ink"
            : !atPointer
              ? "text-ink bg-hover shadow-[inset_0_0_0_1px_var(--line)]"
              : null,
        },
        style.forward(triggerStyle ?? {}),
      )}
      data-bordered={bordered}
      aria-label={label}
      popovertarget={id}
    >
      {@render trigger()}
    </button>
  {/if}
  <div
    bind:this={popover}
    {@attach menuPopover}
    {@attach scrollbar()}
    {...style(
      menuButton.positionAnchor(),
      "fixed inset-auto z-30 grid overflow-y-auto overscroll-contain my-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 p-1.5 text-ink bg-raised rounded-ui-md border border-line shadow-soft",
      "action-menu-flip not-[:popover-open]:hidden backdrop:bg-transparent",
      point
        ? "top-(--menu-y) right-auto bottom-auto left-(--menu-x) m-0"
        : placement === "above"
          ? "[position-area:block-start_span-inline-start]"
          : "[position-area:block-end_span-inline-end]",
      {
        "--menu-x": `${point?.x ?? 0}px`,
        "--menu-y": `${point?.y ?? 0}px`,
      },
    )}
    {id}
    data-action-popover
    popover="auto"
    ontoggle={(event) => {
      if (event.target !== event.currentTarget) {
        return;
      }
      open = event.newState === "open";
      if (!open) {
        point = null;
        atPointer = false;
      }
    }}
    aria-label={label}
  >
    {@render children()}
  </div>
</div>

<script lang="ts" module>
  import type { ComponentProps } from "svelte";

  export interface MenuSubject {
    title: string;
    subtitle?: string | undefined;
    artwork?: Pick<ComponentProps<typeof Artwork>, "id" | "title" | "artwork" | "kind"> | undefined;
  }
</script>

<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import { flushSync, tick, type Snippet } from "svelte";

  import Artwork from "#lib/ui/Artwork.svelte";
  import { onActionMenuOpen, type MenuPoint } from "#lib/ui/context-menu.ts";
  import { menuSheet, showsMenuSheets } from "#lib/ui/menu-sheet.ts";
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
    subject,
    open = $bindable(false),
    children,
  }: {
    id: string;
    label: string;
    defaultMenu?: boolean;
    bordered?: boolean;
    /** Omits the trigger button's hover background for rows that highlight as a whole. */
    plain?: boolean;
    /**
     * Expands the trigger button's touch target to cover the full row height and adjacent margin
     * on touch screens so missed taps do not play the track. On hover devices, `track-row-menu`
     * reveals the button only when the row is hovered or focused.
     */
    fillsRow?: boolean;
    /** Preferred vertical placement relative to the trigger (`"above"` for bottom-edge controls). */
    placement?: "below" | "above";
    triggerStyle?: StyleProps | undefined;
    /** Custom trigger button snippet; when omitted, the menu opens only as a context menu at the pointer. */
    trigger?: Snippet | undefined;
    /** Item summary header displayed at the top of bottom-sheet menus (not shown in anchored popovers). */
    subject?: MenuSubject;
    /** Whether the menu is open; set by the menu itself. */
    open?: boolean;
    children: Snippet;
  } = $props();

  // Evaluated when opening and preserved until close animation finishes.
  let sheet = $state(false);
  // Lazily mount menu contents on first open; eager submenus on every list row slowed scrolling.
  let drawn = $state(false);
  let popover = $state<HTMLElement>();
  // Viewport coordinates when opened at a pointer position instead of anchored to the trigger button.
  let point = $state<MenuPoint | null>(null);
  // True when opened via right-click/context menu rather than the trigger button.
  let atPointer = $state(false);

  // Close the menu if an ancestor container scrolls, matching native context menus, while allowing
  // the menu and its submenus to scroll internally. A sheet is not anchored to anything that could
  // scroll away, and the browser itself scrolls what is behind it, such as to keep a page of the full
  // player snapped when the lyrics above it change.
  $effect(() => {
    if (!open || sheet) {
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

  async function openAt({ x, y, source, pointerId }: MenuPoint) {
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
    if (pointerId !== undefined) {
      try {
        // Capture the active touch pointer so releasing it outside does not immediately dismiss the menu.
        popover.setPointerCapture(pointerId);
      } catch {
        // Ignore if the pointer has already been released.
      }
    }
    const margin = 8;
    const { width, height } = popover.getBoundingClientRect();
    // Flip to the opposite side of the pointer when near viewport edges so a menu corner stays anchored.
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

  const menu = style.ref("menu");
  const menuButton = style.ref("menu-button");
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
              ? "text-ink bg-hover"
              : null,
        },
        style.forward(triggerStyle),
      )}
      data-bordered={bordered}
      data-row-menu={fillsRow ? "" : undefined}
      aria-label={label}
      popovertarget={id}
    >
      {@render trigger()}
    </button>
  {/if}
  <div
    bind:this={popover}
    {@attach menuPopover}
    {@attach menuSheet}
    {@attach (node) => {
      // Handle cases where the popover was opened via its HTML popovertarget button before hydration.
      if (node.matches(":popover-open")) {
        sheet = showsMenuSheets();
        drawn = true;
      }
    }}
    {...style(
      menuButton.positionAnchor(),
      "fixed z-30 flex flex-col text-ink not-[:popover-open]:hidden backdrop:bg-transparent",
      sheet
        ? "action-menu-sheet"
        : [
            "inset-auto my-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 bg-raised rounded-ui-md border border-line shadow-soft action-menu-flip",
            point
              ? "top-(--menu-y) right-auto bottom-auto left-(--menu-x) m-0"
              : placement === "above"
                ? "[position-area:block-start_span-inline-start]"
                : "[position-area:block-end_span-inline-end]",
          ],
      {
        "--menu-x": `${point?.x ?? 0}px`,
        "--menu-y": `${point?.y ?? 0}px`,
      },
    )}
    {id}
    data-action-popover
    data-bottom-sheet={sheet || undefined}
    popover="auto"
    onbeforetoggle={(event) => {
      if (event.target === event.currentTarget && event.newState === "open") {
        // Flush synchronously before showing so bottom-sheet layout exists for its slide-in animation.
        flushSync(() => {
          sheet = showsMenuSheets();
          drawn = true;
        });
      }
    }}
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
          <span
            {...style("mx-auto mb-2 h-1 w-9 bg-muted/50 rounded-full")}
            aria-hidden="true"
          ></span>
          {#if subject}
            <div
              {...style("flex mb-2 min-w-0 px-3 pt-1 pb-3 items-center gap-3 border-line border-b")}
            >
              {#if subject.artwork}
                <Artwork {...subject.artwork} size="row" />
              {/if}
              <span {...style("grid min-w-0 gap-0.5")}>
                <strong {...style("line-clamp-2 leading-tight")}>
                  {subject.title}
                </strong>
                {#if subject.subtitle}
                  <small {...style("truncate text-sm text-muted")}>
                    {subject.subtitle}
                  </small>
                {/if}
              </span>
            </div>
          {/if}
        {/if}
        {@render children()}
      </div>
    {/if}
  </div>
</div>

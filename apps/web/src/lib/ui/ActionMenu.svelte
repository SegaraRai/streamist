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
     * height and the space around it, where missing it would play the track. With a pointer that
     * hovers, `track-row-menu` on the row shows it only while the row is in use.
     */
    fillsRow?: boolean;
    /** Where the menu opens; a trigger at the bottom of the screen opens it above. */
    placement?: "below" | "above";
    triggerStyle?: StyleProps | undefined;
    /** Without one, the menu has no button and opens only at the pointer. */
    trigger?: Snippet | undefined;
    /** What the menu acts on, which a sheet names: it does not open beside it as a menu does. */
    subject?: MenuSubject;
    children: Snippet;
  } = $props();

  // Decided when the menu opens, and kept while it leaves.
  let sheet = $state(false);
  // Set from the first time it opens: a list has a menu on every row, and closed ones, with their
  // submenus, made scrolling slow.
  let drawn = $state(false);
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
        // Released outside, the finger that opened the menu would dismiss it.
        popover.setPointerCapture(pointerId);
      } catch {
        // It is up already.
      }
    }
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
        style.forward(triggerStyle ?? {}),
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
      // Its button works before the page is hydrated.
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
        // Before it shows: laid out as it was, a sheet would have nowhere to slide in from.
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
          <span {...style("mx-auto mb-2 h-1 w-9 bg-muted/50 rounded-full")} aria-hidden="true"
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

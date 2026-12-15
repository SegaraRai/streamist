<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import { onDestroy, type Snippet } from "svelte";

  import { closePopoverOnAction } from "#lib/ui/popover.ts";

  let {
    id,
    label,
    icon,
    disabled = false,
    children,
  }: {
    id: string;
    label: string;
    icon: StyleProps;
    /** Set when there is nothing in it to choose. */
    disabled?: boolean;
    children: Snippet;
  } = $props();

  const trigger = style.ref("trigger");

  let button = $state<HTMLButtonElement>();
  let popover = $state<HTMLElement>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let openedByHover = false;

  // A mouse opens the submenu by resting on it. Leaving waits a moment, so that the pointer can
  // cross the gap between the two menus.
  function hover(event: PointerEvent, open: boolean) {
    if (event.pointerType !== "mouse" || disabled) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        if (!open) {
          popover?.hidePopover();
        } else if (button?.isConnected && !popover?.matches(":popover-open")) {
          openedByHover = true;
          popover?.showPopover({ source: button });
        }
      },
      open ? 80 : 220,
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
    {...style(trigger, trigger.asAnchor(), "w-full action-menu-item")}
    type="button"
    {disabled}
    popovertarget={id}
    onclick={(event) => {
      // A click on what hovering just opened must not toggle it shut.
      if (openedByHover && popover?.matches(":popover-open")) {
        event.preventDefault();
      }
      openedByHover = false;
    }}
  >
    <span {...style(style.forward(icon))}></span>
    <span {...style("truncate min-w-0 flex-1")}>{label}</span>
    <span {...style("icon-lucide--chevron-right text-muted text-sm")}></span>
  </button>
  <div
    bind:this={popover}
    {...style(
      trigger.positionAnchor(),
      "fixed inset-auto z-40 grid overflow-y-auto overscroll-contain mx-1.5 -mt-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 p-1.5 text-ink bg-raised rounded-ui-md border border-line shadow-soft",
      "[position-area:span-block-end_inline-end] action-menu-flip not-[:popover-open]:hidden backdrop:bg-transparent",
    )}
    {id}
    popover="auto"
    aria-label={label}
    use:closePopoverOnAction
  >
    {@render children()}
  </div>
</div>
